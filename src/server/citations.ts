import type { Citation } from '../shared/types';
import type { MemoryRecord, RetrievedChunk, SearchSource } from './domain';

function markerNumbers(text: string, prefix = ''): Set<number> {
  const expression = prefix === 'D' ? /\[D(\d+)]/g : /(?<!D)\[(\d+)]/g;
  return new Set([...text.matchAll(expression)].map((match) => Number(match[1])));
}

export function webCitations(answer: string, sources: SearchSource[]): Citation[] {
  const used = markerNumbers(answer);
  const selected = used.size ? sources.filter((_, index) => used.has(index + 1)) : sources;
  return selected.map((source) => ({
    type: 'web',
    title: source.title,
    url: source.url,
    excerpt: source.snippet.slice(0, 240),
  }));
}

export function documentCitations(answer: string, chunks: RetrievedChunk[]): Citation[] {
  const used = markerNumbers(answer, 'D');
  const selected = used.size ? chunks.filter((_, index) => used.has(index + 1)) : chunks;
  const seen = new Set<string>();
  return selected.flatMap((chunk) => {
    const key = `${chunk.documentId}:${chunk.chunkIndex}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{
      type: 'document' as const,
      title: chunk.fileName,
      documentId: chunk.documentId,
      fileName: chunk.fileName,
      location: `${chunk.locationType} ${chunk.locationValue}`,
      chunkIndex: chunk.chunkIndex,
      excerpt: chunk.text.replace(/\s+/g, ' ').slice(0, 240),
    }];
  });
}

export function memoryCitations(records: MemoryRecord[]): Citation[] {
  return records.map((memory) => ({
    type: 'memory',
    title: memory.topic,
    excerpt: memory.summary.slice(0, 300),
  }));
}
