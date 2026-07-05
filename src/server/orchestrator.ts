import type { ChatResponse } from '../shared/types';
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
import { retrieveChunks } from './rag/retrieval';
import { searchWeb } from './research/search';
import { debugError, debugLog } from './debug-logger';

function isPriorConversationQuestion(message: string): boolean {
  return /what did we|earlier|previous(?:ly)?|last time|do you remember|we discussed|we said/i.test(message);
}

export async function handleChat(sessionId: string, message: string): Promise<ChatResponse> {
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
    else if (documents.length === 1) documentIds = [documents[0].id];
  }
  await debugLog('orchestration', 'document-references-resolved', {
    requestedReferences: route.documentReferences,
    resolvedDocumentIds: documentIds,
  });

  const specialistDrafts: string[] = [];
  let sources: SearchSource[] = [];
  let chunks: RetrievedChunk[] = [];
  let degraded = false;

  if (route.intents.includes('research')) {
    try {
      sources = await searchWeb(route.researchQuery ?? message);
      specialistDrafts.push(`Research Agent:\n${await answerResearch(route.researchQuery ?? message, sources)}`);
    } catch (error) {
      await debugError('orchestration', 'research-stage-failed', error, { query: route.researchQuery ?? message });
      const reason = error instanceof Error ? error.message : 'Web search was unavailable.';
      specialistDrafts.push(`Research Agent:\nI could not complete web research: ${reason}`);
      degraded = true;
    }
  }

  if (route.intents.includes('document')) {
    if (!documents.length) {
      specialistDrafts.push('Document Agent:\nNo documents have been uploaded in this session. Ask the user to upload a supported file.');
    } else {
      const retrieval = await retrieveChunks(sessionId, message, documentIds);
      chunks = retrieval.chunks;
      degraded ||= retrieval.degraded;
      specialistDrafts.push(`Document Agent:\n${await answerDocuments(message, chunks)}`);
      if (documentIds.length) await setActiveDocuments(sessionId, documentIds);
    }
  }

  if (route.intents.includes('writing')) {
    const factualBrief = specialistDrafts.length
      ? specialistDrafts.join('\n\n')
      : memories.map((memory) => `Earlier discussion: ${memory.summary}`).join('\n');
    const draft = await writeContent(message, route.writing, factualBrief);
    specialistDrafts.push(`Writer Agent draft (return this faithfully):\n${draft}`);
  }

  await debugLog('orchestration', 'specialists-complete', {
    specialistDrafts,
    webSources: sources,
    retrievedChunks: chunks,
    degraded,
  });

  const answer = await finalizeAnswer({ sessionId, userMessage: message, route, specialistDrafts, memories });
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
  });

  await saveTurnMemory({ sessionId, route, message, answer, documentIds: referencedDocumentIds });
  await debugLog('orchestration', 'request-complete', { answer });
  return { answer, route, citations, referencedDocumentIds, degraded };
}
