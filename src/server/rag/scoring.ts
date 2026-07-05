import type { RetrievedChunk, StoredChunk } from '../domain';

const stopWords = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'i', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'what', 'when', 'where', 'which', 'who',
  'with', 'you', 'your', 'about', 'document', 'file',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9_-]*/g)?.filter((token) => token.length > 1 && !stopWords.has(token)) ?? [];
}

export function cosineSimilarity(a: number[] | null, b: number[] | null): number {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] ** 2;
    normB += b[index] ** 2;
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

export function keywordScore(query: string, text: string): number {
  const queryTokens = [...new Set(tokenize(query))];
  if (!queryTokens.length) return 0;
  const documentTokens = new Set(tokenize(text));
  const matches = queryTokens.filter((token) => documentTokens.has(token)).length;
  return matches / queryTokens.length;
}

function locationBoost(query: string, chunk: StoredChunk): number {
  const normalized = query.toLowerCase();
  const location = chunk.locationValue.toLowerCase();
  const requested = new RegExp(`\\b${chunk.locationType}\\s*${location.replace(/[^a-z0-9]/g, '\\s*')}\\b`, 'i');
  return requested.test(normalized) ? 0.05 : 0;
}

export function scoreChunks(
  chunks: StoredChunk[],
  query: string,
  queryEmbedding: number[] | null,
  preferredDocumentIds: string[] = [],
): RetrievedChunk[] {
  const preferred = new Set(preferredDocumentIds);
  return chunks
    .map((chunk) => {
      const rawVector = cosineSimilarity(queryEmbedding, chunk.embedding);
      const vectorScore = queryEmbedding && chunk.embedding ? (rawVector + 1) / 2 : 0;
      const words = keywordScore(query, chunk.text);
      const hasVector = Boolean(queryEmbedding?.length && chunk.embedding?.length);
      const base = hasVector ? vectorScore * 0.7 + words * 0.3 : words;
      const metadataBoost = (preferred.has(chunk.documentId) ? 0.1 : 0) + locationBoost(query, chunk);
      return { ...chunk, vectorScore, keywordScore: words, score: Math.min(1, base + metadataBoost) };
    })
    .sort((a, b) => b.score - a.score || a.chunkIndex - b.chunkIndex);
}

export function selectTopChunks(scored: RetrievedChunk[], topK: number, comparison = false): RetrievedChunk[] {
  if (!comparison) return scored.slice(0, topK);
  const byDocument = new Map<string, RetrievedChunk[]>();
  for (const chunk of scored) {
    const current = byDocument.get(chunk.documentId) ?? [];
    current.push(chunk);
    byDocument.set(chunk.documentId, current);
  }
  const selected: RetrievedChunk[] = [];
  let round = 0;
  while (selected.length < topK) {
    let added = false;
    for (const chunks of byDocument.values()) {
      if (chunks[round] && selected.length < topK) {
        selected.push(chunks[round]);
        added = true;
      }
    }
    if (!added) break;
    round += 1;
  }
  return selected;
}
