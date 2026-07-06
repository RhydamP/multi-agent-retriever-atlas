import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from '../domain';
import { isBroadSummaryQuery, selectRepresentativeChunks } from './retrieval';

function chunk(index: number): RetrievedChunk {
  return { id: String(index), documentId: 'doc', fileName: 'doc.pdf', locationType: 'page', locationValue: String(index + 1), chunkIndex: index, text: `chunk ${index}`, embedding: null, vectorScore: 0, keywordScore: 0, score: 0 };
}

describe('summary retrieval', () => {
  it('recognizes broad summary questions', () => {
    expect(isBroadSummaryQuery('Summarize this document')).toBe(true);
    expect(isBroadSummaryQuery('What information is in the first document?')).toBe(true);
    expect(isBroadSummaryQuery('What content is in the latest PDF?')).toBe(true);
    expect(isBroadSummaryQuery('Describe the second file')).toBe(true);
    expect(isBroadSummaryQuery('What is the invoice total?')).toBe(false);
  });

  it('samples beginning, middle, and end chunks', () => {
    expect(selectRepresentativeChunks(Array.from({ length: 9 }, (_, index) => chunk(index)), 3).map(({ chunkIndex }) => chunkIndex)).toEqual([0, 4, 8]);
  });
});
