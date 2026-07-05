import { describe, expect, it } from 'vitest';
import { cosineSimilarity, keywordScore, scoreChunks, selectTopChunks } from './scoring';
import type { StoredChunk } from '../domain';

function chunk(overrides: Partial<StoredChunk>): StoredChunk {
  return {
    id: 'chunk-1',
    documentId: 'doc-1',
    fileName: 'plan.pdf',
    locationType: 'page',
    locationValue: '1',
    chunkIndex: 0,
    text: 'The launch budget is fifty thousand dollars.',
    embedding: [1, 0],
    ...overrides,
  };
}

describe('hybrid RAG scoring', () => {
  it('calculates cosine similarity and keyword overlap', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(keywordScore('What is the launch budget?', 'The launch budget is $50,000.')).toBe(1);
  });

  it('combines vector, keyword, and preferred-document metadata', () => {
    const results = scoreChunks(
      [chunk({}), chunk({ id: 'chunk-2', documentId: 'doc-2', text: 'Unrelated notes', embedding: [0, 1] })],
      'launch budget',
      [1, 0],
      ['doc-1'],
    );
    expect(results[0].documentId).toBe('doc-1');
    expect(results[0].score).toBeGreaterThan(results[1].score);
  });

  it('represents each document during comparisons', () => {
    const scored = scoreChunks(
      [chunk({ id: 'a1' }), chunk({ id: 'a2', chunkIndex: 1 }), chunk({ id: 'b1', documentId: 'doc-2' })],
      'compare launch budget',
      [1, 0],
    );
    expect(new Set(selectTopChunks(scored, 2, true).map(({ documentId }) => documentId))).toEqual(new Set(['doc-1', 'doc-2']));
  });
});
