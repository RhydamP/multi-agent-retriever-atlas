import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from './domain';
import { extractiveDocumentFallback, extractiveDocumentSummary, isModelTimeout } from './orchestrator';

describe('document response degradation', () => {
  it('distinguishes timeouts from other failures', () => {
    expect(isModelTimeout(new DOMException('operation timed out', 'TimeoutError'))).toBe(true);
    expect(isModelTimeout(new Error('connection refused'))).toBe(false);
  });

  it('returns a cited extract when model output is unusable', () => {
    const chunk: RetrievedChunk = { id: 'c1', documentId: 'd1', fileName: 'guide.pdf', locationType: 'page', locationValue: '2', chunkIndex: 1, text: 'The launch date is 14 August.', embedding: null, vectorScore: 0, keywordScore: 1, score: 1 };
    expect(extractiveDocumentFallback([chunk])).toContain('The launch date is 14 August.');
    expect(extractiveDocumentFallback([chunk])).toContain('[D1]');
    expect(extractiveDocumentSummary([chunk])).toContain('## Summary of guide.pdf');
    expect(extractiveDocumentSummary([chunk])).toContain('[D1]');
  });
});
