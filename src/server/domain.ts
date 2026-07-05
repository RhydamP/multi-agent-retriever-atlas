import type { Citation, DocumentRecord } from '../shared/types';

export interface ExtractedSection {
  locationType: 'page' | 'slide' | 'sheet' | 'section';
  locationValue: string;
  text: string;
}

export interface ChunkInput extends ExtractedSection {
  chunkIndex: number;
  embedding: number[] | null;
}

export interface StoredChunk extends ChunkInput {
  id: string;
  documentId: string;
  fileName: string;
}

export interface RetrievedChunk extends StoredChunk {
  vectorScore: number;
  keywordScore: number;
  score: number;
}

export interface MemoryRecord {
  id: string;
  sessionId: string;
  topic: string;
  summary: string;
  relatedDocumentIds: string[];
  embedding: number[] | null;
  createdAt: string;
}

export interface SearchSource {
  title: string;
  url: string;
  snippet: string;
  content: string;
  authorityScore: number;
}

export interface AgentAnswer {
  text: string;
  citations: Citation[];
  documentIds?: string[];
}

export interface UploadResult {
  document: DocumentRecord;
  warnings: string[];
}
