import { config } from '../config';
import { listChunks } from '../db';
import type { RetrievedChunk } from '../domain';
import { embedText } from '../../mastra/models';
import { scoreChunks, selectTopChunks } from './scoring';
import { debugError, debugLog } from '../debug-logger';

export async function retrieveChunks(
  sessionId: string,
  query: string,
  documentIds: string[] = [],
): Promise<{ chunks: RetrievedChunk[]; degraded: boolean }> {
  const chunks = await listChunks(sessionId, documentIds);
  await debugLog('rag.retrieval', 'corpus-loaded', {
    query,
    requestedDocumentIds: documentIds,
    candidateChunkCount: chunks.length,
  });
  let queryEmbedding: number[] | null = null;
  let degraded = false;
  try {
    queryEmbedding = await embedText(query);
    await debugLog('rag.retrieval', 'query-embedded', { embeddingDimensions: queryEmbedding.length });
  } catch (error) {
    degraded = true;
    await debugError('rag.retrieval', 'embedding-failed-keyword-fallback', error);
  }
  const comparison = /compare|difference|versus|\bvs\b|both|all (?:documents|files)/i.test(query) && documentIds.length > 1;
  const scored = scoreChunks(chunks, query, queryEmbedding, documentIds);
  const selected = selectTopChunks(scored, config.ragTopK, comparison);
  await debugLog('rag.retrieval', 'scored-and-selected', {
    comparisonMode: comparison,
    configuredTopK: config.ragTopK,
    allScores: scored.map(({ embedding: _embedding, ...chunk }) => chunk),
    selectedChunks: selected.map(({ embedding: _embedding, ...chunk }) => chunk),
    degraded,
  });
  return { chunks: selected, degraded };
}
