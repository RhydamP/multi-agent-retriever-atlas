import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { config, supportedExtensions } from './config';
import { initializeDatabase, listDocuments, listMemories } from './db';
import { ingestFile } from './documents/ingest';
import { deleteDocument, DocumentNotFoundError } from './documents/delete';
import { handleChat } from './orchestrator';
import { providerHealth } from '../mastra/models';
import { mastra } from '../mastra';
import type { ChatRequest, HealthResponse } from '../shared/types';
import { debugError, debugLog, withDebugTrace } from './debug-logger';

process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error('[fatal] Uncaught exception; the server process will restart.', { origin, error });
});
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled promise rejection.', reason);
});

// Request flow: API -> typed Orchestrator route -> deterministic specialist calls
// -> grounded final answer -> Mastra short-term memory + compact long-term memory.
const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxFileSize, files: 10 },
  fileFilter: (_request, file, callback) => {
    const supported = supportedExtensions.has(path.extname(file.originalname).toLowerCase());
    if (supported) callback(null, true);
    else callback(new Error(`Unsupported file type: ${path.extname(file.originalname)}`));
  },
});

function asyncRoute(
  handler: (request: Request, response: Response, next: NextFunction) => Promise<void>,
) {
  return (request: Request, response: Response, next: NextFunction) => {
    void handler(request, response, next).catch(next);
  };
}

app.get('/api/health', asyncRoute(async (_request, response) => {
  const provider = await providerHealth();
  const body: HealthResponse = {
    ok: provider.llm,
    provider: config.modelProvider,
    model: config.llmModel,
    embeddingProvider: config.embeddingProvider,
    embeddingModel: config.embeddingModel,
    llmAvailable: provider.llm,
    embeddingAvailable: provider.embedding,
    database: true,
    searchProvider: config.tavilyApiKey ? 'tavily' : 'duckduckgo',
    notes: provider.notes,
  };
  response.json(body);
}));

app.get('/api/documents', asyncRoute(async (request, response) => {
  const sessionId = String(request.query.sessionId ?? '').trim();
  if (!sessionId) {
    response.status(400).json({ error: 'sessionId is required.' });
    return;
  }
  response.json({ documents: await listDocuments(sessionId) });
}));

app.delete('/api/documents/:documentId', asyncRoute(async (request, response) => {
  const sessionId = String(request.query.sessionId ?? '').trim();
  const documentId = String(request.params.documentId ?? '').trim();
  if (!sessionId || !documentId) {
    response.status(400).json({ error: 'sessionId and documentId are required.' });
    return;
  }
  try {
    const fileName = await deleteDocument(sessionId, documentId);
    response.json({ deletedDocumentId: documentId, fileName });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      response.status(404).json({ error: error.message });
      return;
    }
    throw error;
  }
}));

app.get('/api/memory', asyncRoute(async (request, response) => {
  const sessionId = String(request.query.sessionId ?? '').trim();
  if (!sessionId) {
    response.status(400).json({ error: 'sessionId is required.' });
    return;
  }
  response.json({ memories: await listMemories(sessionId) });
}));

app.post('/api/upload', upload.array('files', 10), asyncRoute(async (request, response) => {
  const sessionId = String(request.body.sessionId ?? '').trim();
  const files = (request.files as Express.Multer.File[] | undefined) ?? [];
  if (!sessionId || !files.length) {
    response.status(400).json({ error: 'sessionId and at least one file are required.' });
    return;
  }
  const results = [];
  for (const file of files) {
    results.push(await ingestFile({
      sessionId,
      fileName: file.originalname,
      buffer: file.buffer,
      sizeBytes: file.size,
    }));
  }
  response.status(201).json({ documents: results.map(({ document }) => document), warnings: results.flatMap(({ warnings }) => warnings) });
}));

app.post('/api/chat', asyncRoute(async (request, response) => {
  const { sessionId, message } = request.body as Partial<ChatRequest>;
  if (!sessionId?.trim() || !message?.trim()) {
    response.status(400).json({ error: 'sessionId and message are required.' });
    return;
  }
  const traceId = randomUUID();
  response.setHeader('x-debug-trace-id', traceId);
  const result = await withDebugTrace(
    { traceId, sessionId: sessionId.trim(), userPrompt: message.trim() },
    async () => {
      await debugLog('api.chat', 'request-received', {
        method: request.method,
        path: request.path,
        sessionId: sessionId.trim(),
        completeUserPrompt: message.trim(),
        modelConfiguration: {
          provider: config.modelProvider,
          model: config.llmModel,
          embeddingProvider: config.embeddingProvider,
          embeddingModel: config.embeddingModel,
        },
      });
      try {
        const health = await providerHealth();
        await debugLog('api.chat', 'provider-health', health);
        if (!health.llm) {
          const unavailable = {
            error: `The ${config.modelProvider} language model is unavailable. For Ollama, run: ollama pull ${config.llmModel}`,
            notes: health.notes,
          };
          await debugLog('api.chat', 'rejected-model-unavailable', unavailable);
          response.status(503).json(unavailable);
          return undefined;
        }
        const chatResult = await handleChat(sessionId.trim(), message.trim());
        await debugLog('api.chat', 'response-sent', chatResult);
        return chatResult;
      } catch (error) {
        await debugError('api.chat', 'request-failed', error);
        throw error;
      }
    },
  );
  if (result) response.json({ ...result, debugTraceId: traceId });
}));

const clientDist = path.resolve(process.cwd(), 'dist/client');
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/^(?!\/api).*/, (_request, response) => response.sendFile(path.join(clientDist, 'index.html')));
}

app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  const status = error instanceof multer.MulterError ? 400 : 500;
  console.error(error);
  response.status(status).json({ error: message });
});

await initializeDatabase();
void mastra; // Ensures Mastra initializes its local storage and registers all agents.
app.listen(config.port, () => {
  console.log(`Multi-Agent Assistant API listening on http://localhost:${config.port}`);
});

export { app };
