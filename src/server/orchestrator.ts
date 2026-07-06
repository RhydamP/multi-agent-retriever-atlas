import type { ChatResponse, ResponseWarning } from '../shared/types';
import {
  answerDocuments,
  answerResearch,
  classifyRequest,
  finalizeAnswer,
  writeContent,
} from '../mastra/agents';
import { resolveDocumentReferences } from './aliases';
import { documentCitations, memoryCitations, webCitations } from './citations';
import { getActiveDocuments, listDocuments, setActiveDocuments } from './db';
import type { RetrievedChunk, SearchSource } from './domain';
import { retrieveMemories, saveTurnMemory } from './memory';
import { isBroadSummaryQuery, retrieveChunks } from './rag/retrieval';
import { searchWeb } from './research/search';
import { debugError, debugLog } from './debug-logger';

function isPriorConversationQuestion(message: string): boolean {
  return /what did we|earlier|previous(?:ly)?|last time|do you remember|we discussed|we said/i.test(message);
}

export function isModelTimeout(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  return name === 'AbortError' || name === 'TimeoutError' || /timed? ?out|timeout|aborted due to timeout/i.test(message);
}

export function extractiveDocumentFallback(chunks: RetrievedChunk[]): string {
  if (!chunks.length) return 'I could not find readable passages in the selected document.';
  return `The document model did not return a usable answer, so here are the most relevant extracted passages:\n\n${chunks
    .slice(0, 4)
    .map((chunk, index) => `- **${chunk.fileName}, ${chunk.locationType} ${chunk.locationValue}:** ${chunk.text.replace(/\s+/g, ' ').slice(0, 420)}${chunk.text.length > 420 ? '…' : ''} [D${index + 1}]`)
    .join('\n')}`;
}

export function extractiveDocumentSummary(chunks: RetrievedChunk[]): string {
  if (!chunks.length) return 'I could not find readable passages to summarize in the selected document.';
  const fileNames = [...new Set(chunks.map(({ fileName }) => fileName))];
  const bullets = chunks.slice(0, 6).map((chunk, index) => {
    const text = chunk.text
      .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}\s*:\s*\d{2}\s*(?:AM|PM)?/gi, '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 360);
    return `- ${text}${chunk.text.length > 360 ? '…' : ''} [D${index + 1}]`;
  });
  return `## Summary of ${fileNames.join(', ')}\n\n${bullets.join('\n')}`;
}

export function instantChatReply(message: string): string | undefined {
  if (/^(?:hi|hello|hey|hoi|hola|namaste|yo+|sup|what'?s up)[!.?\s]*$/i.test(message)) {
    return 'Hello! How can I help you today?';
  }
  if (/^(?:thanks|thank you)[!.\s]*$/i.test(message)) {
    return "You're welcome!";
  }
  if (/^how are you[?.!\s]*$/i.test(message)) {
    return "I'm doing well and ready to help. What would you like to work on?";
  }
  if (/^who are you[?.!\s]*$/i.test(message)) {
    return 'I’m your multi-agent assistant for web research, document analysis, and content writing.';
  }
  if (/^what can you do[?.!\s]*$/i.test(message)) {
    return 'I can research topics with sources, analyze uploaded documents, compare files, and write content such as emails, blogs, and posts.';
  }
  if (/^help[?.!\s]*$/i.test(message)) {
    return 'Try uploading a document and asking for a summary, requesting web research with sources, or asking me to write content from your files.';
  }
  return undefined;
}

export async function handleChat(sessionId: string, message: string): Promise<ChatResponse> {
  const immediateAnswer = instantChatReply(message);
  if (immediateAnswer) {
    const route = {
      intents: ['chat'] as const,
      knowledgeSource: 'none' as const,
      documentReferences: [],
      reasoning: 'Instant deterministic chat response',
    };
    const response: ChatResponse = {
      answer: immediateAnswer,
      route: { ...route, intents: [...route.intents] },
      citations: [],
      referencedDocumentIds: [],
      degraded: false,
      warnings: [],
    };
    await debugLog('orchestration', 'instant-chat-response', {
      originalUserPrompt: message,
      skippedStages: ['session-context', 'memory-retrieval', 'model-routing', 'specialists', 'model-synthesis'],
      response,
    });
    return response;
  }

  const [documents, activeDocumentIds] = await Promise.all([listDocuments(sessionId), getActiveDocuments(sessionId)]);
  await debugLog('orchestration', 'session-context-loaded', {
    originalUserPrompt: message,
    documents,
    activeDocumentIds,
  });
  const memories = await retrieveMemories(sessionId, message, activeDocumentIds);
  const route = await classifyRequest(message, {
    documentNames: documents.map(({ fileName }) => fileName),
    memories,
  });
  await debugLog('orchestration', 'route-decided', route);

  let documentIds = await resolveDocumentReferences(sessionId, route.documentReferences, message);
  if (route.intents.includes('document') && !documentIds.length) {
    if (/compare|both|all (?:documents|files)/i.test(message)) documentIds = documents.map(({ id }) => id);
    else if (activeDocumentIds.length) documentIds = activeDocumentIds;
    else if (documents.length === 1) documentIds = [documents[0].id];
  }
  await debugLog('orchestration', 'document-references-resolved', {
    requestedReferences: route.documentReferences,
    resolvedDocumentIds: documentIds,
  });

  const specialistDrafts: string[] = [];
  let researchDraft: string | undefined;
  let documentDraft: string | undefined;
  let writerDraft: string | undefined;
  let sources: SearchSource[] = [];
  let chunks: RetrievedChunk[] = [];
  let degraded = false;
  const warnings: ResponseWarning[] = [];

  if (route.intents.includes('research')) {
    try {
      sources = await searchWeb(route.researchQuery ?? message);
      researchDraft = await answerResearch(route.researchQuery ?? message, sources);
      specialistDrafts.push(`Research Agent:\n${researchDraft}`);
    } catch (error) {
      await debugError('orchestration', 'research-stage-failed', error, { query: route.researchQuery ?? message });
      const reason = error instanceof Error ? error.message : 'Web search was unavailable.';
      researchDraft = `I could not complete web research: ${reason}`;
      specialistDrafts.push(`Research Agent:\n${researchDraft}`);
      degraded = true;
      warnings.push({
        code: isModelTimeout(error) ? 'model_timeout' : 'service_error',
        message: isModelTimeout(error) ? 'The research model timed out.' : 'Web research was unavailable.',
      });
    }
  }

  if (route.intents.includes('document')) {
    if (!documents.length) {
      documentDraft = 'No documents have been uploaded in this session. Please upload a supported file first.';
      specialistDrafts.push(`Document Agent:\n${documentDraft}`);
    } else {
      try {
        const retrieval = await retrieveChunks(sessionId, message, documentIds);
        chunks = retrieval.chunks;
        degraded ||= retrieval.degraded;
        warnings.push(...retrieval.warnings);
        documentDraft = isBroadSummaryQuery(message)
          ? extractiveDocumentSummary(chunks)
          : await answerDocuments(message, chunks);
        specialistDrafts.push(`Document Agent:\n${documentDraft}`);
        if (documentIds.length) await setActiveDocuments(sessionId, documentIds);
      } catch (error) {
        const timeout = isModelTimeout(error);
        const empty = error instanceof Error && /empty response|output limit while thinking/i.test(error.message);
        await debugError('orchestration', 'document-stage-failed', error, { documentIds, timeout, empty, retrievedChunks: chunks });
        documentDraft = extractiveDocumentFallback(chunks);
        specialistDrafts.push(`Document Agent:\n${documentDraft}`);
        degraded = true;
        warnings.push({
          code: timeout ? 'model_timeout' : empty ? 'model_empty' : 'service_error',
          message: timeout
            ? 'The document model timed out; extracted passages are shown instead.'
            : empty
              ? 'The document model returned no final answer; extracted passages are shown instead.'
              : 'Document generation failed; extracted passages are shown instead.',
        });
      }
    }
  }

  if (route.intents.includes('writing')) {
    const factualBrief = specialistDrafts.length
      ? specialistDrafts.join('\n\n')
      : memories.map((memory) => `Earlier discussion: ${memory.summary}`).join('\n');
    try {
      writerDraft = await writeContent(message, route.writing, factualBrief);
      specialistDrafts.push(`Writer Agent draft (return this faithfully):\n${writerDraft}`);
    } catch (error) {
      await debugError('orchestration', 'writer-stage-failed', error);
      const reason = error instanceof Error ? error.message : 'Content writing was unavailable.';
      writerDraft = `I could not complete the writing request: ${reason}`;
      specialistDrafts.push(`Writer Agent:\n${writerDraft}`);
      degraded = true;
      warnings.push({ code: isModelTimeout(error) ? 'model_timeout' : 'service_error', message: isModelTimeout(error) ? 'The writing model timed out.' : 'The writing model was unavailable.' });
    }
  }

  await debugLog('orchestration', 'specialists-complete', {
    specialistDrafts,
    webSources: sources,
    retrievedChunks: chunks,
    degraded,
  });

  let answer: string;
  let answerStrategy: 'chat-direct' | 'writer-direct' | 'research-direct' | 'document-direct' | 'orchestrator-synthesis';
  const immediateChatAnswer = route.intents.length === 1 && route.intents[0] === 'chat'
    ? instantChatReply(message)
    : undefined;
  if (immediateChatAnswer) {
    answer = immediateChatAnswer;
    answerStrategy = 'chat-direct';
  } else if (writerDraft) {
    answer = writerDraft;
    answerStrategy = 'writer-direct';
  } else if (researchDraft && !documentDraft) {
    answer = researchDraft;
    answerStrategy = 'research-direct';
  } else if (documentDraft && !researchDraft) {
    answer = documentDraft;
    answerStrategy = 'document-direct';
  } else {
    answerStrategy = 'orchestrator-synthesis';
    try {
      answer = await finalizeAnswer({ sessionId, userMessage: message, route, specialistDrafts, memories });
    } catch (error) {
      await debugError('orchestration', 'final-synthesis-failed', error, { specialistDrafts });
      answer = [writerDraft, researchDraft, documentDraft].filter(Boolean).join('\n\n')
        || 'I could not generate a response in time. Please try again with a more specific request.';
      degraded = true;
      warnings.push({ code: isModelTimeout(error) ? 'model_timeout' : 'service_error', message: isModelTimeout(error) ? 'The final response model timed out.' : 'Final response synthesis was unavailable.' });
    }
  }
  const citations = [
    ...webCitations(answer, sources),
    ...documentCitations(answer, chunks),
    ...(isPriorConversationQuestion(message) ? memoryCitations(memories) : []),
  ];
  const referencedDocumentIds = [...new Set([...documentIds, ...chunks.map(({ documentId }) => documentId)])];

  await debugLog('orchestration', 'final-response-assembled', {
    answer,
    route,
    citations,
    referencedDocumentIds,
    degraded,
    warnings,
    answerStrategy,
  });

  await saveTurnMemory({ sessionId, route, message, answer, documentIds: referencedDocumentIds });
  await debugLog('orchestration', 'request-complete', { answer });
  return { answer, route, citations, referencedDocumentIds, degraded, warnings };
}
