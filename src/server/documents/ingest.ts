import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MDocument } from '@mastra/rag';
import { config } from '../config';
import { aliasesForDocument } from '../aliases';
import { createDocument, finishDocument, insertChunks, listDocuments, setActiveDocuments, upsertAliases } from '../db';
import type { ChunkInput, UploadResult } from '../domain';
import { embedTexts } from '../../mastra/models';
import { extractDocument, isHighlyGarbledText } from './extract';

function safeFileName(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase();
  const stem = path.basename(fileName, extension).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
  return `${stem.slice(0, 80)}${extension}`;
}

async function chunkSections(sections: Awaited<ReturnType<typeof extractDocument>>): Promise<ChunkInput[]> {
  const chunks: ChunkInput[] = [];
  let chunkIndex = 0;
  for (const section of sections) {
    const document = MDocument.fromText(section.text);
    const sectionChunks = await document.chunk({ strategy: 'recursive', maxSize: 800, overlap: 120 });
    for (const chunk of sectionChunks) {
      const text = chunk.text.trim();
      if (!text) continue;
      chunks.push({ ...section, text, chunkIndex, embedding: null });
      chunkIndex += 1;
    }
  }
  return chunks;
}

async function addEmbeddings(chunks: ChunkInput[]): Promise<boolean> {
  try {
    const batchSize = 24;
    for (let start = 0; start < chunks.length; start += batchSize) {
      const batch = chunks.slice(start, start + batchSize);
      const embeddings = await embedTexts(batch.map(({ text }) => text));
      batch.forEach((chunk, index) => {
        chunk.embedding = embeddings[index] ?? null;
      });
    }
    return chunks.every(({ embedding }) => Boolean(embedding?.length));
  } catch {
    return false;
  }
}

function representativeText(chunks: ChunkInput[]): string {
  if (chunks.length <= 8) return chunks.map(({ text }) => text).join('\n\n').slice(0, 12_000);
  const selected = [...chunks.slice(0, 3), ...chunks.slice(Math.max(3, Math.floor(chunks.length / 2) - 1), Math.floor(chunks.length / 2) + 1), ...chunks.slice(-3)];
  return selected.map(({ text }) => text).join('\n\n').slice(0, 12_000);
}

function fallbackSummary(fileName: string, chunks: ChunkInput[]): string {
  const excerpt = representativeText(chunks).replace(/\s+/g, ' ').slice(0, 500);
  return excerpt ? `${fileName}: ${excerpt}${excerpt.length === 500 ? '…' : ''}` : `${fileName}: no readable text was extracted.`;
}

export async function ingestFile(input: {
  sessionId: string;
  fileName: string;
  buffer: Buffer;
  sizeBytes: number;
}): Promise<UploadResult> {
  const warnings: string[] = [];
  const sections = await extractDocument(input.fileName, input.buffer);
  if (!sections.length) throw new Error('No readable text was found in this file. Scanned documents require OCR, which is outside this demo.');
  const garbled = isHighlyGarbledText(sections.map(({ text }) => text).join('\n'));
  if (garbled) {
    warnings.push('Extracted text appears unreadable. This PDF may use a legacy encoded font and likely requires OCR or font-to-Unicode conversion.');
  }
  const chunks = await chunkSections(sections);
  if (!chunks.length) throw new Error('The document produced no searchable chunks.');

  const embedded = garbled ? false : await addEmbeddings(chunks);
  if (!embedded && !garbled) warnings.push('Embeddings were unavailable; this document will use keyword retrieval until it is re-uploaded with the embedding model running.');

  await mkdir(config.uploadDir, { recursive: true });
  const id = randomUUID();
  const storedName = `${id}-${safeFileName(input.fileName)}`;
  const storedPath = path.join(config.uploadDir, storedName);
  await writeFile(storedPath, input.buffer);
  const fileType = path.extname(input.fileName).toLowerCase();
  await createDocument({
    id,
    sessionId: input.sessionId,
    fileName: input.fileName,
    storedPath,
    fileType,
    sizeBytes: input.sizeBytes,
  });
  await insertChunks(id, chunks);

  const summary = garbled
    ? `${input.fileName}: text extraction appears corrupted and requires OCR or legacy-font conversion before it can be summarized reliably.`
    : fallbackSummary(input.fileName, chunks);
  await finishDocument(id, summary, embedded ? 'ready' : 'degraded');

  const documents = await listDocuments(input.sessionId);
  const title = sections[0].text.split(/\n|[.!?]/)[0]?.trim().slice(0, 100);
  await upsertAliases(
    input.sessionId,
    id,
    aliasesForDocument({ fileName: input.fileName, fileType, ordinal: documents.length, title }),
  );
  await setActiveDocuments(input.sessionId, [id]);

  const document = (await listDocuments(input.sessionId)).find((item) => item.id === id)!;
  return { document, warnings };
}
