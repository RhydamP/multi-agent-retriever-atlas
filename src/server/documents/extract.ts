import path from 'node:path';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import ExcelJS from 'exceljs';
import type { ExtractedSection } from '../domain';

function compact(text: string): string {
  return repairPdfText(text)
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function repairPdfText(text: string): string {
  return text
    // Some PDFs map common Latin ligatures to punctuation glyphs. Only repair
    // them when the glyph appears inside a word, so real punctuation survives.
    .replace(/([\p{L}])\s*"\s*([\p{L}])/gu, '$1fi$2')
    .replace(/([\p{L}])\s*#\s*([\p{L}])/gu, '$1fl$2')
    .replace(/([\p{L}])\s*!\s*([\p{L}])/gu, '$1ff$2')
    .replace(/([\p{L}])-\n([\p{Ll}])/gu, '$1$2')
    .replace(/\s+([,.;:!?])/g, '$1');
}

interface PositionedTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEol: boolean;
}

export function linesFromPositionedItems(items: PositionedTextItem[]): string[] {
  const rows: Array<{ y: number; height: number; items: PositionedTextItem[] }> = [];
  for (const item of items.filter(({ text }) => text.trim())) {
    const tolerance = Math.max(2, item.height * 0.4);
    const row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= Math.max(tolerance, candidate.height * 0.4));
    if (row) {
      row.items.push(item);
      row.y = (row.y * (row.items.length - 1) + item.y) / row.items.length;
      row.height = Math.max(row.height, item.height);
    } else {
      rows.push({ y: item.y, height: item.height, items: [item] });
    }
  }

  return rows
    .sort((a, b) => b.y - a.y)
    .map((row) => {
      const ordered = row.items.sort((a, b) => a.x - b.x);
      let line = '';
      let previousEnd: number | undefined;
      for (const item of ordered) {
        const averageCharacterWidth = item.width / Math.max(1, item.text.length);
        const gap = previousEnd === undefined ? 0 : item.x - previousEnd;
        if (line && gap > Math.max(1.5, averageCharacterWidth * 0.35) && !/\s$/.test(line)) line += ' ';
        line += item.text;
        previousEnd = item.x + item.width;
      }
      return compact(line);
    })
    .filter(Boolean);
}

function normalizedMarginLine(line: string): string {
  return line.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

export function removeRepeatedPageMargins(pages: string[][]): string[][] {
  if (pages.length < 2) return pages;
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const margins = [...lines.slice(0, 2), ...lines.slice(-2)];
    for (const value of new Set(margins.map(normalizedMarginLine).filter((line) => line.length >= 4))) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  const repeated = new Set([...counts].filter(([, count]) => count >= Math.max(2, Math.ceil(pages.length * 0.6))).map(([line]) => line));
  return pages.map((lines) => lines.filter((line, index) => {
    const atMargin = index < 2 || index >= lines.length - 2;
    return !atMargin || !repeated.has(normalizedMarginLine(line));
  }));
}

export function isHighlyGarbledText(text: string): boolean {
  const sample = text.slice(0, 20_000);
  if (sample.length < 40) return false;
  const suspicious = (sample.match(/[\uFFFD\uE000-\uF8FF]/g) ?? []).length;
  const controls = (sample.match(/[\u0001-\u0008\u000B\u000C\u000E-\u001F]/g) ?? []).length;
  const printable = (sample.match(/[\p{L}\p{M}\p{N}\p{P}\p{Z}\r\n\t]/gu) ?? []).length;
  const legacyHindiSignals = (sample.match(/(?:\b[a-zA-Z]{0,8}[;=][a-zA-Z]{2,}|[¼½¾]|\b(?:vkSj|ftlds|dks|dk;Z|fuxjkuh|izfr|;kstuk)\b)/g) ?? []).length;
  return suspicious / sample.length > 0.01
    || controls / sample.length > 0.01
    || printable / sample.length < 0.72
    || legacyHindiSignals >= 6;
}

async function extractPdf(buffer: Buffer): Promise<ExtractedSection[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
  const pages: string[][] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const items: PositionedTextItem[] = content.items.flatMap((item) => {
      if (!('str' in item) || !item.str) return [];
      return [{
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width,
        height: item.height || Math.abs(item.transform[3]) || 10,
        hasEol: item.hasEOL,
      }];
    });
    pages.push(linesFromPositionedItems(items));
  }
  const cleanedPages = removeRepeatedPageMargins(pages);
  return cleanedPages.flatMap((lines, index) => {
    const text = compact(lines.join('\n'));
    return text ? [{ locationType: 'page' as const, locationValue: String(index + 1), text }] : [];
  });
}

async function extractDocx(buffer: Buffer): Promise<ExtractedSection[]> {
  const result = await mammoth.extractRawText({ buffer });
  const text = compact(result.value);
  return text ? [{ locationType: 'section', locationValue: 'document', text }] : [];
}

function collectXmlText(node: unknown, output: string[]): void {
  if (typeof node === 'string' || typeof node === 'number') return;
  if (Array.isArray(node)) {
    node.forEach((item) => collectXmlText(item, output));
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if ((key === 'a:t' || key === 't') && (typeof value === 'string' || typeof value === 'number')) {
      output.push(String(value));
    } else {
      collectXmlText(value, output);
    }
  }
}

async function extractPptx(buffer: Buffer): Promise<ExtractedSection[]> {
  const zip = await JSZip.loadAsync(buffer);
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0]) - Number(b.match(/\d+/)?.[0]));
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: true });
  const sections: ExtractedSection[] = [];
  for (const [index, name] of slideNames.entries()) {
    const xml = await zip.file(name)!.async('string');
    const textNodes: string[] = [];
    collectXmlText(parser.parse(xml), textNodes);
    const text = compact(textNodes.join('\n'));
    if (text) sections.push({ locationType: 'slide', locationValue: String(index + 1), text });
  }
  return sections;
}

async function extractXlsx(buffer: Buffer): Promise<ExtractedSection[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  return workbook.worksheets.flatMap((sheet) => {
    const rows: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => values.push(cell.text));
      rows.push(values.join(','));
    });
    const text = compact(rows.join('\n'));
    return text ? [{ locationType: 'sheet' as const, locationValue: sheet.name, text }] : [];
  });
}

export async function extractDocument(fileName: string, buffer: Buffer): Promise<ExtractedSection[]> {
  const extension = path.extname(fileName).toLowerCase();
  switch (extension) {
    case '.pdf':
      return extractPdf(buffer);
    case '.docx':
      return extractDocx(buffer);
    case '.pptx':
      return extractPptx(buffer);
    case '.xlsx':
      return extractXlsx(buffer);
    case '.txt':
    case '.md': {
      const text = compact(buffer.toString('utf8'));
      return text ? [{ locationType: 'section', locationValue: 'document', text }] : [];
    }
    default:
      throw new Error(`Unsupported file type: ${extension || 'unknown'}`);
  }
}
