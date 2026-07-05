import { describe, expect, it } from 'vitest';
import { documentCitations, webCitations } from './citations';
import type { RetrievedChunk, SearchSource } from './domain';

describe('citation mapping', () => {
  it('returns only web sources cited by marker', () => {
    const sources: SearchSource[] = [
      { title: 'One', url: 'https://one.test', snippet: 'one', content: '', authorityScore: 1 },
      { title: 'Two', url: 'https://two.test', snippet: 'two', content: '', authorityScore: 1 },
    ];
    expect(webCitations('Supported by [2].', sources).map(({ title }) => title)).toEqual(['Two']);
  });

  it('maps document markers to location metadata', () => {
    const chunks: RetrievedChunk[] = [{
      id: 'c1', documentId: 'd1', fileName: 'deck.pptx', locationType: 'slide', locationValue: '4',
      chunkIndex: 3, text: 'Launch date is June.', embedding: null, vectorScore: 0, keywordScore: 1, score: 1,
    }];
    expect(documentCitations('The launch is in June [D1].', chunks)[0]).toMatchObject({ location: 'slide 4', chunkIndex: 3 });
  });
});
