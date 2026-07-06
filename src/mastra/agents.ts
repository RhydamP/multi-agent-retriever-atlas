import { Agent } from '@mastra/core/agent';
import { z } from 'zod';
import type { RouteDecision, WritingRequirements } from '../shared/types';
import type { MemoryRecord, RetrievedChunk, SearchSource } from '../server/domain';
import { getLanguageModel } from './models';
import { conversationMemory } from './memory';
import { debugError, debugLog } from '../server/debug-logger';
import { config } from '../server/config';

const routeSchema = z.object({
  intents: z.array(z.enum(['research', 'document', 'writing', 'chat'])).min(1),
  knowledgeSource: z.enum(['web', 'documents', 'conversation', 'mixed', 'none']),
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

const ollamaNoThinking = config.modelProvider === 'ollama'
  ? { ollama: { think: false } }
  : undefined;

function modelPrompt(prompt: string): string {
  // Qwen3 understands this prompt switch even on Ollama versions that ignore the
  // native `think: false` request option. Keeping both makes local behavior robust.
  return config.modelProvider === 'ollama' ? `/no_think\n${prompt}` : prompt;
}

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

function requireAgentText(result: { text?: string }, agentName: string): string {
  let text = result.text?.trim();
  // Some Ollama/Qwen combinations return reasoning in the text field (sometimes
  // even omitting the opening tag). Retain the raw result in logs, but never show
  // internal reasoning in the user-facing response.
  const reasoningEnd = text?.lastIndexOf('</think>') ?? -1;
  if (reasoningEnd >= 0) text = text!.slice(reasoningEnd + '</think>'.length).trim();
  if (!text) {
    throw new Error(`${agentName} returned an empty response, usually because the local model exhausted its output limit while thinking.`);
  }
  return text;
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

const greetingPattern = /^(?:hi|hello|hey|hoi|hola|namaste|yo+|sup|what'?s up|thanks|thank you|good (?:morning|afternoon|evening))[!.?\s]*$/i;
const simpleChatPattern = /^(?:how are you|who are you|what can you do|help)[?.!\s]*$/i;
const writingPattern = /\b(write|draft|compose|rewrite|create|generate|prepare|turn)\b.*\b(blog|email|post|linkedin|tweet|thread|copy|press release|caption|announcement|article|research(?: report| paper)?|report|paper)/i;
const documentPattern = /\b(doc|docs|document|documents|file|files|pdf|docx|pptx|deck|presentation|spreadsheet|xlsx|worksheet|sheet|upload|uploaded|knowledge base|page|slide|first file|second file|third file|first document|second document|third document|that file|that document|compare (?:them|documents|files))\b/i;
const contextualKnowledgePattern = /\b(knowledge (?:you|we) have|what (?:you|we) know|provided (?:knowledge|information|content)|available (?:knowledge|information)|use (?:the|our) knowledge)\b/i;
const strongResearchPattern = /(?:^|[.!?]\s*)\s*(?:research|investigate)\b|\b(search(?: the)? web|look up|find (?:web )?sources|web sources?|online sources?|research (?:online|on the web|with sources))\b/i;
const weakResearchPattern = /\b(latest|current|tell me about)\b/i;
const generalResearchPattern = /^(?:please\s+)?(?:who (?:is|are|was|were|founded|created|invented)|what (?:is|are|was|were|caused)|when (?:is|was|did|does|will)|where (?:is|are|was|were|did)|which (?:is|are|was|were)|why (?:is|are|was|were|did|does)|how (?:is|are|was|were|did|does|many|much)|explain)\b/i;

export function fallbackRoute(message: string, context: { hasDocuments?: boolean } = {}): RouteDecision {
  const lower = message.toLowerCase();
  const intents = new Set<RouteDecision['intents'][number]>();
  const hasDocumentIntent = documentPattern.test(message)
    || (Boolean(context.hasDocuments) && contextualKnowledgePattern.test(message));
  const hasWritingIntent = writingPattern.test(message);
  const hasExplicitResearchIntent = strongResearchPattern.test(message)
    || (weakResearchPattern.test(message) && !hasDocumentIntent);
  const hasGeneralResearchIntent = generalResearchPattern.test(message) && !/\b(my|our|we|you|your)\b/i.test(message);

  if (hasWritingIntent) intents.add('writing');
  if (hasDocumentIntent) intents.add('document');
  if (hasExplicitResearchIntent || (hasGeneralResearchIntent && !hasDocumentIntent)) intents.add('research');
  if (!intents.size) intents.add('chat');

  const knowledgeSource = intents.has('document') && intents.has('research')
    ? 'mixed'
    : intents.has('document')
      ? 'documents'
      : intents.has('research')
        ? 'web'
        : /\b(earlier|previous|remember|we discussed|we said)\b/i.test(message)
          ? 'conversation'
          : 'none';

  const rawFormat = lower.match(/\b(blog(?: post)?|email|linkedin post|social post|tweet|thread|press release|marketing copy|caption|article|research(?: report| paper)?|report|paper)\b/)?.[1];
  const format = rawFormat === 'research' ? 'research report' : rawFormat;
  const tone = lower.match(/\b(professional|friendly|casual|formal|persuasive|witty|empathetic|confident)\b/)?.[1];
  const length = lower.match(/\b(short|brief|long|detailed|\d+ words?)\b/)?.[1];
  return {
    intents: [...intents],
    knowledgeSource,
    documentReferences: [],
    researchQuery: intents.has('research') ? message : undefined,
    writing: intents.has('writing') ? { format, tone, length } : undefined,
    reasoning: 'Deterministic fallback route',
  };
}

/**
 * Returns a route only when explicit wording makes the intent safe to infer.
 * Ambiguous follow-ups still go through the model-based classifier with memory.
 */
export function tryDeterministicRoute(message: string, context: { hasDocuments?: boolean } = {}): RouteDecision | null {
  if (greetingPattern.test(message) || simpleChatPattern.test(message)) {
    return { ...fallbackRoute(message, context), reasoning: 'High-confidence greeting route' };
  }
  // Phrases such as "what you know" may refer to documents, conversation memory,
  // or general model knowledge. Let the LLM inspect session context before routing.
  if (contextualKnowledgePattern.test(message) && !documentPattern.test(message) && !strongResearchPattern.test(message)) return null;
  if (writingPattern.test(message) || documentPattern.test(message) || strongResearchPattern.test(message) || weakResearchPattern.test(message)) {
    return { ...fallbackRoute(message, context), reasoning: 'High-confidence explicit intent route' };
  }
  if (generalResearchPattern.test(message) && !/\b(my|our|we|you|your)\b/i.test(message)) {
    return { ...fallbackRoute(message, context), reasoning: 'High-confidence general research route' };
  }
  return null;
}

/** Keeps a syntactically valid model decision semantically consistent. */
export function normalizeRoute(decision: RouteDecision): RouteDecision {
  const intents = new Set(decision.intents);
  if (decision.knowledgeSource === 'documents') intents.add('document');
  if (decision.knowledgeSource === 'web') intents.add('research');
  if (decision.knowledgeSource === 'mixed') {
    intents.add('document');
    intents.add('research');
  }
  if (intents.size > 1) intents.delete('chat');
  if (!intents.size) intents.add('chat');

  const knowledgeSource = intents.has('document') && intents.has('research')
    ? 'mixed'
    : intents.has('document')
      ? 'documents'
      : intents.has('research')
        ? 'web'
        : decision.knowledgeSource === 'conversation'
          ? 'conversation'
          : 'none';

  return {
    ...decision,
    intents: [...intents],
    knowledgeSource,
    researchQuery: intents.has('research') ? decision.researchQuery : undefined,
    writing: intents.has('writing') ? decision.writing : undefined,
  };
}

export async function classifyRequest(
  message: string,
  context: { documentNames: string[]; memories: MemoryRecord[] },
): Promise<RouteDecision> {
  const routingContext = { hasDocuments: context.documentNames.length > 0 };
  const fallback = fallbackRoute(message, routingContext);
  const deterministic = tryDeterministicRoute(message, routingContext);
  if (deterministic) {
    await debugLog('orchestrator.routing', 'deterministic-route-used', {
      originalUserPrompt: message,
      decision: deterministic,
    });
    return deterministic;
  }
  const prompt = `Classify this user request for deterministic routing.

Intent definitions:
- research: needs current/general web information or reliable external sources
- document: asks about uploaded files, including summaries, comparisons, extraction, or pronoun references
- writing: requests authored content such as a blog, email, post, research report, or marketing copy
- chat: ordinary conversation needing none of the specialists

Set knowledgeSource to web, documents, conversation, mixed, or none.
The noun "research" can be a writing format and does not by itself require web research.
"Write a research report from the uploaded knowledge" means document + writing with knowledgeSource documents.
"Research this topic online" means research with knowledgeSource web.
Use multiple intents when needed. Document-based writing must include document and writing. Web-research-based writing must include research and writing.
Known documents: ${context.documentNames.join(', ') || 'none'}
Relevant older memories: ${context.memories.map((memory) => memory.summary).join('\n') || 'none'}
User request: ${message}`;
  const completePrompt = modelPrompt(prompt);
  await debugLog('orchestrator.routing', 'input', {
    originalUserPrompt: message,
    availableDocuments: context.documentNames,
    retrievedLongTermMemories: context.memories,
    fallbackDecision: fallback,
    agentSystemInstructions: orchestratorInstructions,
    completeModelPrompt: completePrompt,
  });
  try {
    const result = await orchestratorAgent.generate(completePrompt, {
      structuredOutput: {
        schema: routeSchema,
        errorStrategy: 'fallback',
        fallbackValue: fallback,
        jsonPromptInjection: true,
      },
      modelSettings: { temperature: 0, maxOutputTokens: 220, maxRetries: 0 },
      providerOptions: ollamaNoThinking,
      abortSignal: AbortSignal.timeout(15_000),
    });
    const decision = normalizeRoute(routeSchema.parse(result.object ?? fallback) as RouteDecision);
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
  // Three focused extracts are enough for the demo and keep local-model latency manageable.
  const evidenceSources = sources.slice(0, 3);
  const evidence = evidenceSources
    .map((source, index) => `[${index + 1}] ${source.title}\nURL: ${source.url}\n${(source.content || source.snippet || 'No extractable text.').slice(0, 1_600)}`)
    .join('\n\n---\n\n');
  const prompt = modelPrompt(`Research question: ${query}

Answer directly in at most 120 words. Use only the evidence below, cite claims with [1], [2], or [3], and say when evidence is insufficient. Do not describe your reasoning or append a word count.

Web evidence:\n${evidence}`);
  await debugLog('research-agent', 'input', { query, sources: evidenceSources, agentSystemInstructions: researchInstructions, completeModelPrompt: prompt });
  const result = await researchAgent.generate(prompt, {
    modelSettings: { temperature: 0.1, maxOutputTokens: 260, maxRetries: 0 },
    providerOptions: ollamaNoThinking,
    abortSignal: AbortSignal.timeout(35_000),
  });
  await debugLog('research-agent', 'output', agentResultForLog(result));
  return requireAgentText(result, 'Research Agent');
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
  const prompt = modelPrompt(`User request: ${question}\n\nRetrieved document chunks:\n${context}`);
  await debugLog('document-agent', 'input', { question, retrievedChunks: chunks, agentSystemInstructions: documentInstructions, completeModelPrompt: prompt });
  const result = await documentAgent.generate(prompt, {
    modelSettings: { temperature: 0.1, maxOutputTokens: 520, maxRetries: 0 },
    providerOptions: ollamaNoThinking,
    abortSignal: AbortSignal.timeout(45_000),
  });
  await debugLog('document-agent', 'output', agentResultForLog(result));
  return requireAgentText(result, 'Document Agent');
}

export async function writeContent(
  request: string,
  requirements: WritingRequirements | undefined,
  factualBrief: string,
): Promise<string> {
  const prompt = modelPrompt(`Writing request: ${request}
Format: ${requirements?.format ?? 'infer from request'}
Tone: ${requirements?.tone ?? 'clear professional'}
Length: ${requirements?.length ?? 'appropriate for the format'}

Factual brief (use when present; do not invent beyond it):
${factualBrief || 'No external factual brief was requested.'}`);
  await debugLog('writer-agent', 'input', { request, requirements, factualBrief, agentSystemInstructions: writerInstructions, completeModelPrompt: prompt });
  const result = await writerAgent.generate(prompt, {
    modelSettings: { temperature: 0.5, maxOutputTokens: 750, maxRetries: 0 },
    providerOptions: ollamaNoThinking,
    abortSignal: AbortSignal.timeout(60_000),
  });
  await debugLog('writer-agent', 'output', agentResultForLog(result));
  return requireAgentText(result, 'Writer Agent');
}

export async function summarizeDocument(fileName: string, representativeText: string): Promise<string> {
  const prompt = modelPrompt(`Summarize ${fileName} in 4-6 concise bullet points. State the document's apparent purpose and key facts.\n\n${representativeText}`);
  await debugLog('document-agent.summary', 'input', { fileName, agentSystemInstructions: documentInstructions, completeModelPrompt: prompt });
  const result = await documentAgent.generate(prompt, {
    modelSettings: { temperature: 0.1, maxOutputTokens: 400, maxRetries: 0 },
    providerOptions: ollamaNoThinking,
    abortSignal: AbortSignal.timeout(45_000),
  });
  await debugLog('document-agent.summary', 'output', agentResultForLog(result));
  return requireAgentText(result, 'Document Agent summary');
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
  const system = modelPrompt(`Complete the user's request using the specialist work below.
If a Writer Agent draft is present, return it faithfully without adding commentary.
If research/document drafts are present, synthesize them but preserve every [n] and [Dn] citation marker.
Relevant older memories are context only; do not mention them unless the user asks about prior discussion.

Route: ${JSON.stringify(input.route)}
Relevant older memories:\n${input.memories.map((memory) => `- ${memory.summary}`).join('\n') || 'none'}
Specialist work:\n${input.specialistDrafts.join('\n\n---\n\n') || 'No specialist was needed; answer conversationally.'}`);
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
  const result = await orchestratorAgent.generate(modelPrompt(input.userMessage), {
    system,
    memory: {
      resource: 'local-demo-user',
      thread: input.sessionId,
      options: { lastMessages: 8 },
    },
    modelSettings: { temperature: 0.2, maxOutputTokens: 520, maxRetries: 0 },
    providerOptions: ollamaNoThinking,
    abortSignal: AbortSignal.timeout(45_000),
  });
  await debugLog('orchestrator.final', 'output', agentResultForLog(result));
  return requireAgentText(result, 'Orchestrator');
}
