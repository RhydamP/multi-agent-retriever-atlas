import path from 'node:path';
import { unlink } from 'node:fs/promises';
import { aliasesForDocument } from '../aliases';
import { config } from '../config';
import { clearAliases, deleteDocumentRecords, getOwnedDocument, listDocuments, upsertAliases } from '../db';

export class DocumentNotFoundError extends Error {}

export function isStoredUpload(filePath: string, uploadDir = config.uploadDir): boolean {
  const relative = path.relative(path.resolve(uploadDir), path.resolve(filePath));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export async function rebuildDocumentAliases(sessionId: string): Promise<void> {
  const documents = await listDocuments(sessionId);
  await clearAliases(sessionId);
  for (const [index, document] of documents.entries()) {
    await upsertAliases(sessionId, document.id, aliasesForDocument({
      fileName: document.fileName,
      fileType: document.fileType,
      ordinal: index + 1,
      includeLatest: index === documents.length - 1,
    }));
  }
}

export async function deleteDocument(sessionId: string, documentId: string): Promise<string> {
  const document = await getOwnedDocument(documentId, sessionId);
  if (!document) throw new DocumentNotFoundError('Document was not found in this session.');
  if (!isStoredUpload(document.storedPath)) throw new Error('Refusing to delete a stored file outside the upload directory.');
  try {
    await unlink(document.storedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await deleteDocumentRecords(documentId, sessionId);
  await rebuildDocumentAliases(sessionId);
  return document.fileName;
}
