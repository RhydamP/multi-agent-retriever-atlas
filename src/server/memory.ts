import { embedText } from '../mastra/models';
import { insertMemory, listMemories } from './db';
import type { MemoryRecord } from './domain';
import { cosineSimilarity, keywordScore, tokenize } from './rag/scoring';
import type { RouteDecision } from '../shared/types';
import { debugError, debugLog } from './debug-logger';

export function isMeaningfulTurn(route: RouteDecision, message: string): boolean {
  return route.intents.some((intent) => intent !== 'chat') || /remember|prefer|call me|my name|that (?:file|document)/i.test(message);
}

export function buildMemorySummary(userMessage: string, answer: string): string {
  const clean = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);
  return `User: ${clean(userMessage, 320)} | Assistant: ${clean(answer, 620)}`;
}

export function topicFromTurn(route: RouteDecision, message: string): string {
  const terms = [...new Set(tokenize(message))].slice(0, 6).join(' ');
  return `${route.intents.join('+')}: ${terms || 'conversation'}`;
}

export async function saveTurnMemory(input: {
  sessionId: string;
  route: RouteDecision;
  message: string;
  answer: string;
  documentIds: string[];
}): Promise<void> {
  if (!isMeaningfulTurn(input.route, input.message)) {
    await debugLog('long-term-memory', 'save-skipped', { reason: 'Turn was classified as non-meaningful.' });
    return;
  }
  const summary = buildMemorySummary(input.message, input.answer);
  let embedding: number[] | null = null;
  try {
    embedding = await embedText(`${input.message}\n${summary}`);
  } catch (error) {
    // Long-term memory remains searchable by keywords when Ollama is unavailable.
    await debugError('long-term-memory', 'embedding-failed', error);
  }
  const saved = await insertMemory({
    sessionId: input.sessionId,
    topic: topicFromTurn(input.route, input.message),
    summary,
    relatedDocumentIds: input.documentIds,
    embedding,
  });
  await debugLog('long-term-memory', 'saved', saved);
}

export function rankMemories(
  records: MemoryRecord[],
  query: string,
  embedding: number[] | null,
  preferredDocumentIds: string[] = [],
): MemoryRecord[] {
  const preferred = new Set(preferredDocumentIds);
  return records
    .map((record) => {
      const lexical = keywordScore(query, `${record.topic} ${record.summary}`);
      const vector = embedding && record.embedding ? (cosineSimilarity(embedding, record.embedding) + 1) / 2 : 0;
      const base = embedding && record.embedding ? vector * 0.7 + lexical * 0.3 : lexical;
      const documentBoost = record.relatedDocumentIds.some((id) => preferred.has(id)) ? 0.25 : 0;
      const score = base + documentBoost;
      return { record, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ record }) => record);
}

export async function retrieveMemories(
  sessionId: string,
  query: string,
  preferredDocumentIds: string[] = [],
): Promise<MemoryRecord[]> {
  const records = await listMemories(sessionId);
  await debugLog('long-term-memory', 'candidates-loaded', {
    query,
    preferredDocumentIds,
    candidateCount: records.length,
    candidates: records,
  });
  if (!records.length) {
    await debugLog('long-term-memory', 'selected', { selected: [], reason: 'No saved memories to rank.' });
    return [];
  }
  let embedding: number[] | null = null;
  try {
    embedding = await embedText(query);
  } catch (error) {
    // Keyword retrieval is the documented degraded mode.
    await debugError('long-term-memory', 'query-embedding-failed', error);
  }
  const selected = rankMemories(records, query, embedding, preferredDocumentIds);
  await debugLog('long-term-memory', 'selected', { selected });
  return selected;
}
