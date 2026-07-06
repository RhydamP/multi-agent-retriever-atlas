import { createClient, type Client } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { config } from './config';
import type { ChunkInput, MemoryRecord, StoredChunk } from './domain';
import type { DocumentRecord } from '../shared/types';

let client: Client | undefined;

export function getDb(): Client {
  client ??= createClient({ url: config.appDbUrl });
  return client;
}

export async function initializeDatabase(): Promise<void> {
  const db = getDb();
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        active_document_ids TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        stored_path TEXT NOT NULL,
        file_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        embedding_status TEXT NOT NULL DEFAULT 'degraded',
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_documents_session ON documents(session_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        location_type TEXT NOT NULL,
        location_value TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        text TEXT NOT NULL,
        embedding TEXT,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id, chunk_index)`,
      `CREATE TABLE IF NOT EXISTS document_aliases (
        session_id TEXT NOT NULL,
        alias TEXT NOT NULL,
        document_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(session_id, alias),
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS memory_records (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        topic TEXT NOT NULL,
        summary TEXT NOT NULL,
        related_document_ids TEXT NOT NULL DEFAULT '[]',
        embedding TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_memory_session ON memory_records(session_id, created_at)`,
    ],
    'write',
  );
}

export async function ensureSession(sessionId: string): Promise<void> {
  const now = new Date().toISOString();
  await getDb().execute({
    sql: `INSERT INTO sessions (id, created_at, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
    args: [sessionId, now, now],
  });
}

export async function createDocument(input: {
  id: string;
  sessionId: string;
  fileName: string;
  storedPath: string;
  fileType: string;
  sizeBytes: number;
}): Promise<void> {
  await ensureSession(input.sessionId);
  await getDb().execute({
    sql: `INSERT INTO documents
      (id, session_id, file_name, stored_path, file_type, size_bytes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      input.id,
      input.sessionId,
      input.fileName,
      input.storedPath,
      input.fileType,
      input.sizeBytes,
      new Date().toISOString(),
    ],
  });
}

export async function finishDocument(
  documentId: string,
  summary: string,
  embeddingStatus: 'ready' | 'degraded',
): Promise<void> {
  await getDb().execute({
    sql: 'UPDATE documents SET summary = ?, embedding_status = ? WHERE id = ?',
    args: [summary, embeddingStatus, documentId],
  });
}

export async function insertChunks(documentId: string, chunks: ChunkInput[]): Promise<void> {
  if (!chunks.length) return;
  await getDb().batch(
    chunks.map((chunk) => ({
      sql: `INSERT INTO chunks
        (id, document_id, location_type, location_value, chunk_index, text, embedding)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        documentId,
        chunk.locationType,
        chunk.locationValue,
        chunk.chunkIndex,
        chunk.text,
        chunk.embedding ? JSON.stringify(chunk.embedding) : null,
      ],
    })),
    'write',
  );
}

function toDocument(row: Record<string, unknown>): DocumentRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    fileName: String(row.file_name),
    fileType: String(row.file_type),
    sizeBytes: Number(row.size_bytes),
    summary: String(row.summary ?? ''),
    chunkCount: Number(row.chunk_count ?? 0),
    embeddingStatus: row.embedding_status === 'ready' ? 'ready' : 'degraded',
    createdAt: String(row.created_at),
  };
}

export async function listDocuments(sessionId: string): Promise<DocumentRecord[]> {
  const result = await getDb().execute({
    sql: `SELECT d.*, COUNT(c.id) AS chunk_count
      FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
      WHERE d.session_id = ? GROUP BY d.id ORDER BY d.created_at ASC`,
    args: [sessionId],
  });
  return result.rows.map((row) => toDocument(row as Record<string, unknown>));
}

export async function getDocumentsByIds(ids: string[]): Promise<DocumentRecord[]> {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const result = await getDb().execute({
    sql: `SELECT d.*, COUNT(c.id) AS chunk_count
      FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
      WHERE d.id IN (${placeholders}) GROUP BY d.id`,
    args: ids,
  });
  return result.rows.map((row) => toDocument(row as Record<string, unknown>));
}

export interface OwnedDocument {
  id: string;
  sessionId: string;
  fileName: string;
  storedPath: string;
}

export async function getOwnedDocument(documentId: string, sessionId: string): Promise<OwnedDocument | null> {
  const result = await getDb().execute({
    sql: 'SELECT id, session_id, file_name, stored_path FROM documents WHERE id = ? AND session_id = ?',
    args: [documentId, sessionId],
  });
  const row = result.rows[0];
  return row ? {
    id: String(row.id),
    sessionId: String(row.session_id),
    fileName: String(row.file_name),
    storedPath: String(row.stored_path),
  } : null;
}

export function removeDocumentReference(ids: string[], documentId: string): string[] {
  return ids.filter((id) => id !== documentId);
}

export async function deleteDocumentRecords(documentId: string, sessionId: string): Promise<void> {
  const [activeIds, memories] = await Promise.all([getActiveDocuments(sessionId), listMemories(sessionId)]);
  await getDb().batch([
    { sql: 'DELETE FROM chunks WHERE document_id = ?', args: [documentId] },
    { sql: 'DELETE FROM document_aliases WHERE session_id = ? AND document_id = ?', args: [sessionId, documentId] },
    { sql: 'DELETE FROM documents WHERE id = ? AND session_id = ?', args: [documentId, sessionId] },
    {
      sql: 'UPDATE sessions SET active_document_ids = ?, updated_at = ? WHERE id = ?',
      args: [JSON.stringify(removeDocumentReference(activeIds, documentId)), new Date().toISOString(), sessionId],
    },
    ...memories
      .filter((memory) => memory.relatedDocumentIds.includes(documentId))
      .map((memory) => ({
        sql: 'UPDATE memory_records SET related_document_ids = ? WHERE id = ? AND session_id = ?',
        args: [JSON.stringify(removeDocumentReference(memory.relatedDocumentIds, documentId)), memory.id, sessionId],
      })),
  ], 'write');
}

export async function clearAliases(sessionId: string): Promise<void> {
  await getDb().execute({ sql: 'DELETE FROM document_aliases WHERE session_id = ?', args: [sessionId] });
}

export async function listChunks(sessionId: string, documentIds: string[] = []): Promise<StoredChunk[]> {
  const filter = documentIds.length ? ` AND d.id IN (${documentIds.map(() => '?').join(',')})` : '';
  const result = await getDb().execute({
    sql: `SELECT c.*, d.file_name FROM chunks c
      JOIN documents d ON d.id = c.document_id
      WHERE d.session_id = ?${filter} ORDER BY d.created_at, c.chunk_index`,
    args: [sessionId, ...documentIds],
  });
  return result.rows.map((row) => ({
    id: String(row.id),
    documentId: String(row.document_id),
    fileName: String(row.file_name),
    locationType: row.location_type as StoredChunk['locationType'],
    locationValue: String(row.location_value),
    chunkIndex: Number(row.chunk_index),
    text: String(row.text),
    embedding: row.embedding ? (JSON.parse(String(row.embedding)) as number[]) : null,
  }));
}

export async function upsertAliases(
  sessionId: string,
  documentId: string,
  aliases: string[],
): Promise<void> {
  const createdAt = new Date().toISOString();
  const unique = [...new Set(aliases.map(normalizeAlias).filter(Boolean))];
  if (!unique.length) return;
  await getDb().batch(
    unique.map((alias) => ({
      sql: `INSERT INTO document_aliases (session_id, alias, document_id, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(session_id, alias) DO UPDATE SET document_id = excluded.document_id, created_at = excluded.created_at`,
      args: [sessionId, alias, documentId, createdAt],
    })),
    'write',
  );
}

export function normalizeAlias(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export async function listAliases(sessionId: string): Promise<Array<{ alias: string; documentId: string }>> {
  const result = await getDb().execute({
    sql: 'SELECT alias, document_id FROM document_aliases WHERE session_id = ? ORDER BY created_at DESC',
    args: [sessionId],
  });
  return result.rows.map((row) => ({ alias: String(row.alias), documentId: String(row.document_id) }));
}

export async function setActiveDocuments(sessionId: string, documentIds: string[]): Promise<void> {
  await ensureSession(sessionId);
  await getDb().execute({
    sql: 'UPDATE sessions SET active_document_ids = ?, updated_at = ? WHERE id = ?',
    args: [JSON.stringify(documentIds), new Date().toISOString(), sessionId],
  });
}

export async function getActiveDocuments(sessionId: string): Promise<string[]> {
  const result = await getDb().execute({
    sql: 'SELECT active_document_ids FROM sessions WHERE id = ?',
    args: [sessionId],
  });
  const value = result.rows[0]?.active_document_ids;
  return value ? (JSON.parse(String(value)) as string[]) : [];
}

export async function insertMemory(memory: Omit<MemoryRecord, 'id' | 'createdAt'>): Promise<MemoryRecord> {
  const record: MemoryRecord = {
    ...memory,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
  };
  await getDb().execute({
    sql: `INSERT INTO memory_records
      (id, session_id, topic, summary, related_document_ids, embedding, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      record.id,
      record.sessionId,
      record.topic,
      record.summary,
      JSON.stringify(record.relatedDocumentIds),
      record.embedding ? JSON.stringify(record.embedding) : null,
      record.createdAt,
    ],
  });
  return record;
}

export async function listMemories(sessionId: string): Promise<MemoryRecord[]> {
  const result = await getDb().execute({
    sql: 'SELECT * FROM memory_records WHERE session_id = ? ORDER BY created_at DESC LIMIT 100',
    args: [sessionId],
  });
  return result.rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    topic: String(row.topic),
    summary: String(row.summary),
    relatedDocumentIds: JSON.parse(String(row.related_document_ids ?? '[]')) as string[],
    embedding: row.embedding ? (JSON.parse(String(row.embedding)) as number[]) : null,
    createdAt: String(row.created_at),
  }));
}
