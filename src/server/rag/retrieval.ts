import { config } from '../config';
import { listChunks } from '../db';
import type { RetrievedChunk } from '../domain';
import { embedText } from '../../mastra/models';
import { scoreChunks, selectTopChunks } from './scoring';
import { debugError, debugLog } from '../debug-logger';
import { isHighlyGarbledText } from '../documents/extract';
import type { ResponseWarning } from '../../shared/types';

export function isBroadSummaryQuery(query: string): boolean {
  const documentReference = String.raw`(?:this|that|the(?:\s+(?:first|second|third|fourth|fifth|latest))?|(?:first|second|third|fourth|fifth|latest))?\s*(?:document|file|pdf)`;
  return /\b(summar(?:y|ize|ise)|overview|main (?:points|ideas|themes)|key (?:points|takeaways))\b/i.test(query)
    || new RegExp(String.raw`\bwhat (?:is|are) ${documentReference}\s+about\b`, 'i').test(query)
    || new RegExp(String.raw`\bwhat (?:information|content|details?) (?:is|are|can be found) in ${documentReference}\b`, 'i').test(query)
    || new RegExp(String.raw`\b(?:describe|outline|give (?:me )?an? (?:summary|overview) of) ${documentReference}\b`, 'i').test(query);
}

export function selectRepresentativeChunks(chunks: RetrievedChunk[], topK: number): RetrievedChunk[] {
  const groups = new Map<string, RetrievedChunk[]>();
  for (const chunk of chunks) groups.set(chunk.documentId, [...(groups.get(chunk.documentId) ?? []), chunk]);
  const selected: RetrievedChunk[] = [];
  const perDocument = Math.max(1, Math.floor(topK / Math.max(1, groups.size)));
  for (const group of groups.values()) {
    const ordered = group.sort((a, b) => a.chunkIndex - b.chunkIndex);
    const count = Math.min(perDocument, ordered.length);
    for (let index = 0; index < count; index += 1) {
      const position = count === 1 ? 0 : Math.round(index * (ordered.length - 1) / (count - 1));
      if (!selected.includes(ordered[position])) selected.push(ordered[position]);
    }
  }
  return selected.slice(0, topK);
}

export async function retrieveChunks(
  sessionId: string,
  query: string,
  documentIds: string[] = [],
): Promise<{ chunks: RetrievedChunk[]; degraded: boolean; warnings: ResponseWarning[] }> {
  const chunks = await listChunks(sessionId, documentIds);
  await debugLog('rag.retrieval', 'corpus-loaded', {
    query,
    requestedDocumentIds: documentIds,
    candidateChunkCount: chunks.length,
  });
  const warnings: ResponseWarning[] = [];
  const broadSummary = isBroadSummaryQuery(query);
  let queryEmbedding: number[] | null = null;
  let degraded = false;
  try {
    if (broadSummary) throw new Error('Representative summary retrieval does not require a query embedding.');
    queryEmbedding = await embedText(query);
    await debugLog('rag.retrieval', 'query-embedded', { embeddingDimensions: queryEmbedding.length });
  } catch (error) {
    if (!broadSummary) {
      degraded = true;
      warnings.push({ code: 'embedding_failure', message: 'Embeddings were unavailable, so keyword retrieval was used.' });
      await debugError('rag.retrieval', 'embedding-failed-keyword-fallback', error);
    }
  }
  const comparison = /compare|difference|versus|\bvs\b|both|all (?:documents|files)/i.test(query) && documentIds.length > 1;
  const scored = scoreChunks(chunks, query, queryEmbedding, documentIds);
  const selected = broadSummary
    ? selectRepresentativeChunks(scored, config.ragTopK)
    : selectTopChunks(scored, config.ragTopK, comparison);
  if (isHighlyGarbledText(selected.map(({ text }) => text).join('\n'))) {
    degraded = true;
    warnings.push({ code: 'extraction_warning', message: 'The extracted text appears garbled, possibly due to a legacy encoded font. OCR or font conversion is recommended.' });
  }
  await debugLog('rag.retrieval', 'scored-and-selected', {
    comparisonMode: comparison,
    broadSummaryMode: broadSummary,
    configuredTopK: config.ragTopK,
    allScores: scored.map(({ embedding: _embedding, ...chunk }) => chunk),
    selectedChunks: selected.map(({ embedding: _embedding, ...chunk }) => chunk),
    degraded,
  });
  return { chunks: selected, degraded, warnings };
}
