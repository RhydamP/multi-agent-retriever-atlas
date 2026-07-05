import { describe, expect, it } from 'vitest';
import { buildMemorySummary, rankMemories } from './memory';
import type { MemoryRecord } from './domain';

describe('long-term memory', () => {
  it('keeps compact user and assistant context', () => {
    expect(buildMemorySummary('What is the budget?', 'It is $50,000.')).toContain('User: What is the budget?');
  });

  it('retrieves a relevant old discussion with keyword fallback', () => {
    const records: MemoryRecord[] = [
      { id: '1', sessionId: 's', topic: 'document marketing budget', summary: 'The marketing PDF budget was $50,000.', relatedDocumentIds: ['d'], embedding: null, createdAt: '2026-01-01' },
      { id: '2', sessionId: 's', topic: 'research weather', summary: 'We discussed rain.', relatedDocumentIds: [], embedding: null, createdAt: '2026-01-02' },
    ];
    expect(rankMemories(records, 'What did we say about the marketing budget?', null)[0].id).toBe('1');
  });

  it('uses related document ids to recover pronoun-based follow-ups', () => {
    const records: MemoryRecord[] = [
      { id: '1', sessionId: 's', topic: 'document launch', summary: 'We extracted the target date.', relatedDocumentIds: ['active-pdf'], embedding: null, createdAt: '2026-01-01' },
    ];
    expect(rankMemories(records, 'What did we say about that PDF?', null, ['active-pdf'])[0].id).toBe('1');
  });
});
