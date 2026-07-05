import { Agent } from '@mastra/core/agent';
import { z } from 'zod';
import type { RouteDecision, WritingRequirements } from '../shared/types';
import type { MemoryRecord, RetrievedChunk, SearchSource } from '../server/domain';
import { getLanguageModel } from './models';
import { conversationMemory } from './memory';
import { debugError, debugLog } from '../server/debug-logger';

const routeSchema = z.object({
  intents: z.array(z.enum(['research', 'document', 'writing', 'chat'])).min(1),
  documentReferences: z.array(z.string()).default([]),
  researchQuery: z.string().optional(),
  writing: z
    .object({
      format: z.string().optional(),
      tone: z.string().optional(),
      length: z.string().optional(),
    })
    .optional(),
  reasoning: z.string().optional(),
});

const sharedModel = getLanguageModel();

const researchInstructions = `You are a careful research analyst. Use only the supplied web evidence.
Every factual claim must be supported by a numbered citation such as [1]. Never invent a source.
Prefer primary, government, educational, and established institutional sources.
If the evidence is incomplete or conflicting, say so plainly. Return a concise answer followed by no separate source list; the UI renders it.`;

const documentInstructions = `You are a grounded document analyst. Answer only from the supplied document chunks.
Attach a document marker after claims using exactly [D1], [D2], etc., matching the supplied chunk labels.
When comparing documents, represent every requested document and identify missing evidence.
Never fill gaps from general knowledge. Mention file names and page, slide, sheet, or chunk locations naturally.`;

const writerInstructions = `You are a versatile professional writer. Follow the requested format, tone, audience, and length.
When no tone is supplied, use a clear professional tone. Treat supplied research or document briefs as factual boundaries.
Preserve citation markers when the requested content benefits from citations. Return only the finished content.`;

const orchestratorInstructions = `You are the lead assistant in a multi-agent system.
For routing tasks, classify the request without answering it. A request may need multiple intents.
For final-answer tasks, combine the supplied specialist work faithfully, preserve citation markers, and answer the user's latest request directly.
Resolve follow-ups from supplied conversation memories and document references. Never claim a tool or source was used unless specialist evidence is supplied.`;

function agentResultForLog(result: any) {
  return {
    text: result.text,
    object: result.object,
    finishReason: result.finishReason,
    usage: result.usage,
    warnings: result.warnings,
    steps: Array.isArray(result.steps)
      ? result.steps.map((step: any, index: number) => ({
          index,
          text: step.text,
          finishReason: step.finishReason,
          usage: step.usage,
          toolCalls: step.toolCalls,
          toolResults: step.toolResults,
        }))
      : [],
  };
}

export const researchAgent = new Agent({
  id: 'research-agent',
  name: 'Research Agent',
  description: 'Answers research questions using supplied web evidence and numbered source citations.',
  model: sharedModel,
  instructions: researchInstructions,
});

export const documentAgent = new Agent({
  id: 'document-agent',
  name: 'Document Agent',
  description: 'Answers, summarizes, compares, and extracts details from retrieved document chunks.',
  model: sharedModel,
  instructions: documentInstructions,
});

export const writerAgent = new Agent({
  id: 'writer-agent',
  name: 'Writer Agent',
  description: 'Creates polished blogs, emails, social posts, press releases, and marketing content.',
  model: sharedModel,
  instructions: writerInstructions,
});

export const orchestratorAgent = new Agent({
  id: 'orchestrator-agent',
  name: 'Orchestrator Agent',
  description: 'Classifies requests, coordinates specialist work, and maintains the final conversation.',
  model: sharedModel,
  memory: conversationMemory,
  instructions: orchestratorInstructions,
});

export function fallbackRoute(message: string): RouteDecision {
  const lower = message.toLowerCase();
  const intents = new Set<RouteDecision['intents'][number]>();
  const writingPattern = /\b(write|draft|compose|rewrite|create)\b.*\b(blog|email|post|linkedin|tweet|thread|copy|press release|caption|announcement|article)/i;
  const documentPattern = /\b(document|file|pdf|docx|pptx|deck|presentation|spreadsheet|xlsx|sheet|upload|page|slide|first file|second file|that file|that document|compare (?:them|documents|files))\b/i;
  const researchPattern = /\b(research|search|look up|find sources|web|online|latest|current|who is|what is|why is|how does)\b/i;

  if (writingPattern.test(message)) intents.add('writing');
  if (documentPattern.test(message)) intents.add('document');
  if (researchPattern.test(message) && !/that (?:file|document)/i.test(message)) intents.add('research');
  if (!intents.size) intents.add('chat');

  const format = lower.match(/\b(blog(?: post)?|email|linkedin post|social post|tweet|thread|press release|marketing copy|caption|article)\b/)?.[1];
  const tone = lower.match(/\b(professional|friendly|casual|formal|persuasive|witty|empathetic|confident)\b/)?.[1];
  const length = lower.match(/\b(short|brief|long|detailed|\d+ words?)\b/)?.[1];
  return {
    intents: [...intents],
    documentReferences: [],
    researchQuery: intents.has('research') ? message : undefined,
    writing: intents.has('writing') ? { format, tone, length } : undefined,
    reasoning: 'Deterministic fallback route',
  };
}

export async function classifyRequest(
  message: string,
  context: { documentNames: string[]; memories: MemoryRecord[] },
): Promise<RouteDecision> {
  const fallback = fallbackRoute(message);
  const prompt = `Classify this user request for deterministic routing.

Intent definitions:
- research: needs current/general web information or reliable external sources
- document: asks about uploaded files, including summaries, comparisons, extraction, or pronoun references
- writing: requests authored content such as a blog, email, post, or marketing copy
- chat: ordinary conversation needing none of the specialists

Use multiple intents when needed. Document-based writing must include document and writing. Research-based writing must include research and writing.
Known documents: ${context.documentNames.join(', ') || 'none'}
Relevant older memories: ${context.memories.map((memory) => memory.summary).join('\n') || 'none'}
User request: ${message}`;
  await debugLog('orchestrator.routing', 'input', {
    originalUserPrompt: message,
    availableDocuments: context.documentNames,
    retrievedLongTermMemories: context.memories,
    fallbackDecision: fallback,
    agentSystemInstructions: orchestratorInstructions,
    completeModelPrompt: prompt,
  });
  try {
    const result = await orchestratorAgent.generate(prompt, {
      structuredOutput: {
        schema: routeSchema,
        errorStrategy: 'fallback',
        fallbackValue: fallback,
        jsonPromptInjection: true,
      },
      modelSettings: { temperature: 0, maxRetries: 1 },
    });
    const decision = routeSchema.parse(result.object ?? fallback) as RouteDecision;
    await debugLog('orchestrator.routing', 'output', {
      completeModelResult: agentResultForLog(result),
      validatedDecision: decision,
    });
    return decision;
  } catch (error) {
    await debugError('orchestrator.routing', 'fallback-used', error, { fallbackDecision: fallback });
    return fallback;
  }
}

export async function answerResearch(query: string, sources: SearchSource[]): Promise<string> {
  if (!sources.length) {
    const answer = 'I could not find accessible sources for this question, so I cannot provide a supported research answer.';
    await debugLog('research-agent', 'no-sources', { query, answer });
    return answer;
  }
  const evidence = sources
    .map((source, index) => `[${index + 1}] ${source.title}\nURL: ${source.url}\n${source.content || source.snippet || 'No extractable text.'}`)
    .join('\n\n---\n\n');
  const prompt = `Research question: ${query}\n\nWeb evidence:\n${evidence}`;
  await debugLog('research-agent', 'input', { query, sources, agentSystemInstructions: researchInstructions, completeModelPrompt: prompt });
  const result = await researchAgent.generate(prompt, {
    modelSettings: { temperature: 0.2, maxOutputTokens: 1_200, maxRetries: 1 },
  });
  await debugLog('research-agent', 'output', agentResultForLog(result));
  return result.text;
}

export async function answerDocuments(question: string, chunks: RetrievedChunk[]): Promise<string> {
  if (!chunks.length) {
    const answer = 'I could not find relevant passages in the uploaded documents.';
    await debugLog('document-agent', 'no-chunks', { question, answer });
    return answer;
  }
  const context = chunks
    .map(
      (chunk, index) =>
        `[D${index + 1}] ${chunk.fileName} — ${chunk.locationType} ${chunk.locationValue}, chunk ${chunk.chunkIndex}\n${chunk.text}`,
    )
    .join('\n\n---\n\n');
  const prompt = `User request: ${question}\n\nRetrieved document chunks:\n${context}`;
  await debugLog('document-agent', 'input', { question, retrievedChunks: chunks, agentSystemInstructions: documentInstructions, completeModelPrompt: prompt });
  const result = await documentAgent.generate(prompt, {
    modelSettings: { temperature: 0.1, maxOutputTokens: 1_200, maxRetries: 1 },
  });
  await debugLog('document-agent', 'output', agentResultForLog(result));
  return result.text;
}

export async function writeContent(
  request: string,
  requirements: WritingRequirements | undefined,
  factualBrief: string,
): Promise<string> {
  const prompt = `Writing request: ${request}
Format: ${requirements?.format ?? 'infer from request'}
Tone: ${requirements?.tone ?? 'clear professional'}
Length: ${requirements?.length ?? 'appropriate for the format'}

Factual brief (use when present; do not invent beyond it):
${factualBrief || 'No external factual brief was requested.'}`;
  await debugLog('writer-agent', 'input', { request, requirements, factualBrief, agentSystemInstructions: writerInstructions, completeModelPrompt: prompt });
  const result = await writerAgent.generate(prompt, {
    modelSettings: { temperature: 0.5, maxOutputTokens: 1_600, maxRetries: 1 },
  });
  await debugLog('writer-agent', 'output', agentResultForLog(result));
  return result.text;
}

export async function summarizeDocument(fileName: string, representativeText: string): Promise<string> {
  const prompt = `Summarize ${fileName} in 4-6 concise bullet points. State the document's apparent purpose and key facts.\n\n${representativeText}`;
  await debugLog('document-agent.summary', 'input', { fileName, agentSystemInstructions: documentInstructions, completeModelPrompt: prompt });
  const result = await documentAgent.generate(prompt, {
    modelSettings: { temperature: 0.1, maxOutputTokens: 600, maxRetries: 1 },
  });
  await debugLog('document-agent.summary', 'output', agentResultForLog(result));
  return result.text;
}

export async function finalizeAnswer(input: {
  sessionId: string;
  userMessage: string;
  route: RouteDecision;
  specialistDrafts: string[];
  memories: MemoryRecord[];
}): Promise<string> {
  let recalledShortTermMessages: unknown[] = [];
  try {
    const recalled = await conversationMemory.recall({ threadId: input.sessionId, perPage: false });
    recalledShortTermMessages = recalled.messages.slice(-8);
  } catch (error) {
    await debugError('orchestrator.final', 'short-term-memory-recall-unavailable', error);
  }
  const system = `Complete the user's request using the specialist work below.
If a Writer Agent draft is present, return it faithfully without adding commentary.
If research/document drafts are present, synthesize them but preserve every [n] and [Dn] citation marker.
Relevant older memories are context only; do not mention them unless the user asks about prior discussion.

Route: ${JSON.stringify(input.route)}
Relevant older memories:\n${input.memories.map((memory) => `- ${memory.summary}`).join('\n') || 'none'}
Specialist work:\n${input.specialistDrafts.join('\n\n---\n\n') || 'No specialist was needed; answer conversationally.'}`;
  await debugLog('orchestrator.final', 'input', {
    originalUserPrompt: input.userMessage,
    route: input.route,
    specialistDrafts: input.specialistDrafts,
    retrievedLongTermMemories: input.memories,
    recalledShortTermMessages,
    agentSystemInstructions: orchestratorInstructions,
    completeSystemPrompt: system,
    mastraMemory: { resource: 'local-demo-user', thread: input.sessionId, lastMessages: 8 },
  });
  const result = await orchestratorAgent.generate(input.userMessage, {
    system,
    memory: {
      resource: 'local-demo-user',
      thread: input.sessionId,
      options: { lastMessages: 8 },
    },
    modelSettings: { temperature: 0.2, maxOutputTokens: 1_800, maxRetries: 1 },
  });
  await debugLog('orchestrator.final', 'output', agentResultForLog(result));
  return result.text;
}
