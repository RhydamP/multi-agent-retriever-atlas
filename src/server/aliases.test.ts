import { describe, expect, it } from 'vitest';
import { aliasesForDocument } from './aliases';

describe('document aliases', () => {
  it('creates filename, ordinal, recency, type, and title aliases', () => {
    const aliases = aliasesForDocument({
      fileName: 'Q3 Marketing Deck.pptx',
      fileType: '.pptx',
      ordinal: 1,
      title: 'Launch plan',
    });
    expect(aliases).toContain('first document');
    expect(aliases).toContain('latest uploaded file');
    expect(aliases).toContain('Q3 Marketing Deck');
    expect(aliases).toContain('Launch plan');
  });
});
