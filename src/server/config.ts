import 'dotenv/config';
import path from 'node:path';

const root = process.cwd();

export function resolveGenerationModel(provider: string, env: NodeJS.ProcessEnv = process.env): string {
  switch (provider.toLowerCase()) {
    case 'openai': return env.OPENAI_MODEL ?? env.LLM_MODEL ?? 'gpt-4o-mini';
    case 'gemini':
    case 'google': return env.GEMINI_MODEL ?? env.LLM_MODEL ?? 'gemini-2.5-flash';
    case 'xai':
    case 'grok': return env.XAI_MODEL ?? env.LLM_MODEL ?? 'grok-4.3';
    default: return env.LLM_MODEL ?? 'qwen3:4b';
  }
}

export function resolveEmbeddingModel(provider: string, env: NodeJS.ProcessEnv = process.env): string {
  switch (provider.toLowerCase()) {
    case 'openai': return env.OPENAI_EMBEDDING_MODEL ?? env.EMBEDDING_MODEL ?? 'text-embedding-3-small';
    case 'gemini':
    case 'google': return env.GEMINI_EMBEDDING_MODEL ?? env.EMBEDDING_MODEL ?? 'gemini-embedding-001';
    default: return env.EMBEDDING_MODEL ?? 'nomic-embed-text';
  }
}

const modelProvider = (process.env.MODEL_PROVIDER ?? 'ollama').toLowerCase();
const embeddingProvider = (process.env.EMBEDDING_PROVIDER ?? 'ollama').toLowerCase();

export const config = {
  port: Number(process.env.PORT ?? 4111),
  modelProvider,
  llmModel: resolveGenerationModel(modelProvider),
  embeddingProvider,
  embeddingModel: resolveEmbeddingModel(embeddingProvider),
  ollamaBaseUrl: (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1').replace(/\/$/, ''),
  xaiBaseUrl: (process.env.XAI_BASE_URL ?? 'https://api.x.ai/v1').replace(/\/$/, ''),
  maxFileSize: Number(process.env.MAX_FILE_SIZE_MB ?? 25) * 1024 * 1024,
  ragTopK: Number(process.env.RAG_TOP_K ?? 6),
  appDbUrl: `file:${path.join(root, 'data', 'app.db')}`,
  mastraDbUrl: `file:${path.join(root, 'data', 'mastra.db')}`,
  uploadDir: path.join(root, 'data', 'uploads'),
  tavilyApiKey: process.env.TAVILY_API_KEY,
  debugFullLogs: process.env.DEBUG_FULL_LOGS !== 'false',
  debugLogConsole: process.env.DEBUG_LOG_CONSOLE === 'true',
  debugLogFile: path.resolve(root, process.env.DEBUG_LOG_FILE ?? 'data/debug-traces.jsonl'),
};

export const supportedExtensions = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.txt', '.md']);
