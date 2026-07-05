import 'dotenv/config';
import path from 'node:path';

const root = process.cwd();

export const config = {
  port: Number(process.env.PORT ?? 4111),
  modelProvider: (process.env.MODEL_PROVIDER ?? 'ollama').toLowerCase(),
  llmModel: process.env.LLM_MODEL ?? process.env.OPENAI_MODEL ?? process.env.GEMINI_MODEL ?? 'qwen3:4b',
  embeddingProvider: (process.env.EMBEDDING_PROVIDER ?? 'ollama').toLowerCase(),
  embeddingModel:
    process.env.EMBEDDING_MODEL ??
    process.env.OPENAI_EMBEDDING_MODEL ??
    process.env.GEMINI_EMBEDDING_MODEL ??
    'nomic-embed-text',
  ollamaBaseUrl: (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1').replace(/\/$/, ''),
  maxFileSize: Number(process.env.MAX_FILE_SIZE_MB ?? 25) * 1024 * 1024,
  ragTopK: Number(process.env.RAG_TOP_K ?? 6),
  appDbUrl: `file:${path.join(root, 'data', 'app.db')}`,
  mastraDbUrl: `file:${path.join(root, 'data', 'mastra.db')}`,
  uploadDir: path.join(root, 'data', 'uploads'),
  tavilyApiKey: process.env.TAVILY_API_KEY,
  debugFullLogs: process.env.DEBUG_FULL_LOGS !== 'false',
  debugLogConsole: process.env.DEBUG_LOG_CONSOLE !== 'false',
  debugLogFile: path.resolve(root, process.env.DEBUG_LOG_FILE ?? 'data/debug-traces.jsonl'),
};

export const supportedExtensions = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.txt', '.md']);
