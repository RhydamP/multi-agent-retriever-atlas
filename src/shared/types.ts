export type AgentIntent = 'research' | 'document' | 'writing' | 'chat';

export interface WritingRequirements {
  format?: string;
  tone?: string;
  length?: string;
}

export interface RouteDecision {
  intents: AgentIntent[];
  documentReferences: string[];
  researchQuery?: string;
  writing?: WritingRequirements;
  reasoning?: string;
}

export interface Citation {
  type: 'web' | 'document' | 'memory';
  title: string;
  url?: string;
  documentId?: string;
  fileName?: string;
  location?: string;
  chunkIndex?: number;
  excerpt?: string;
}

export interface DocumentRecord {
  id: string;
  sessionId: string;
  fileName: string;
  fileType: string;
  sizeBytes: number;
  summary: string;
  chunkCount: number;
  embeddingStatus: 'ready' | 'degraded';
  createdAt: string;
}

export interface ChatRequest {
  sessionId: string;
  message: string;
}

export interface ChatResponse {
  answer: string;
  route: RouteDecision;
  citations: Citation[];
  referencedDocumentIds: string[];
  degraded?: boolean;
  debugTraceId?: string;
}

export interface HealthResponse {
  ok: boolean;
  provider: string;
  model: string;
  embeddingProvider: string;
  embeddingModel: string;
  llmAvailable: boolean;
  embeddingAvailable: boolean;
  database: boolean;
  searchProvider: 'tavily' | 'duckduckgo';
  notes: string[];
}
