import { getActiveDocuments, listAliases, listDocuments, normalizeAlias } from './db';

export async function resolveDocumentReferences(
  sessionId: string,
  references: string[],
  message: string,
): Promise<string[]> {
  const [aliases, documents, active] = await Promise.all([
    listAliases(sessionId),
    listDocuments(sessionId),
    getActiveDocuments(sessionId),
  ]);
  const haystacks = [...references, message].map(normalizeAlias);
  const matches: string[] = [];

  for (const { alias, documentId } of aliases) {
    if (haystacks.some((text) => text.includes(alias))) matches.push(documentId);
  }

  if (/\b(that|this|the) (?:document|file|pdf|deck|spreadsheet)\b/i.test(message)) matches.push(...active);
  if (/\b(all|both) (?:documents|files|uploads)\b/i.test(message)) matches.push(...documents.map(({ id }) => id));

  return [...new Set(matches)];
}

export function aliasesForDocument(input: {
  fileName: string;
  fileType: string;
  ordinal: number;
  title?: string;
  includeLatest?: boolean;
}): string[] {
  const ordinals = ['first', 'second', 'third', 'fourth', 'fifth'];
  const extensionLabel = input.fileType.replace(/^\./, '');
  return [
    input.fileName,
    input.fileName.replace(/\.[^.]+$/, ''),
    `${ordinals[input.ordinal - 1] ?? `${input.ordinal}th`} document`,
    `${ordinals[input.ordinal - 1] ?? `${input.ordinal}th`} file`,
    ...(input.includeLatest === false ? [] : [`latest uploaded file`, `latest ${extensionLabel}`]),
    input.title ?? '',
  ];
}
