import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { inspect } from 'node:util';
import { config } from './config';

export interface DebugTraceContext {
  traceId: string;
  sessionId: string;
  userPrompt: string;
  startedAt: number;
}

interface DebugRecord {
  timestamp: string;
  elapsedMs: number | null;
  traceId: string;
  sessionId: string;
  stage: string;
  event: string;
  data: unknown;
}

const traceStorage = new AsyncLocalStorage<DebugTraceContext>();
let fileReady: Promise<void> | undefined;
let writeQueue = Promise.resolve();

function ensureLogDirectory(): Promise<void> {
  fileReady ??= mkdir(path.dirname(config.debugLogFile), { recursive: true }).then(() => undefined);
  return fileReady;
}

function safeData(data: unknown, seen = new WeakSet<object>()): unknown {
  if (data instanceof Error) {
    return { name: data.name, message: data.message, stack: data.stack };
  }
  if (typeof data === 'bigint') return data.toString();
  if (!data || typeof data !== 'object') return data;
  if (seen.has(data)) return '[circular]';
  seen.add(data);
  if (Array.isArray(data)) {
    const result = data.map((item) => safeData(item, seen));
    seen.delete(data);
    return result;
  }

  const result = Object.fromEntries(
    Object.entries(data as Record<string, unknown>).map(([key, value]) => {
      if (/api[_-]?key|authorization|secret|password/i.test(key) || /^(access|auth|bearer|refresh)?[_-]?token$/i.test(key)) {
        return [key, '[redacted]'];
      }
      if (/^embeddings?$/i.test(key) && Array.isArray(value)) return [key, `[omitted ${value.length} dimensions]`];
      return [key, safeData(value, seen)];
    }),
  );
  seen.delete(data);
  return result;
}

export function withDebugTrace<T>(context: Omit<DebugTraceContext, 'startedAt'>, callback: () => Promise<T>): Promise<T> {
  return traceStorage.run({ ...context, startedAt: Date.now() }, callback);
}

export function currentTraceId(): string | undefined {
  return traceStorage.getStore()?.traceId;
}

export async function debugLog(stage: string, event: string, data: unknown): Promise<void> {
  if (!config.debugFullLogs) return;
  const context = traceStorage.getStore();
  const record: DebugRecord = {
    timestamp: new Date().toISOString(),
    elapsedMs: context ? Date.now() - context.startedAt : null,
    traceId: context?.traceId ?? 'unscoped',
    sessionId: context?.sessionId ?? 'unscoped',
    stage,
    event,
    data: safeData(data),
  };

  if (config.debugLogConsole) {
    const heading = `\n[TRACE ${record.traceId}] [${record.stage}] ${record.event} +${record.elapsedMs ?? 0}ms`;
    console.log(heading);
    console.log(inspect(record.data, { depth: null, colors: true, maxArrayLength: null, maxStringLength: null, compact: false }));
  }

  await ensureLogDirectory();
  const line = `${JSON.stringify(record)}\n`;
  writeQueue = writeQueue.then(() => appendFile(config.debugLogFile, line, 'utf8'));
  await writeQueue;
}

export async function debugError(stage: string, event: string, error: unknown, extra?: unknown): Promise<void> {
  await debugLog(stage, event, {
    error: safeData(error),
    extra,
  });
}
