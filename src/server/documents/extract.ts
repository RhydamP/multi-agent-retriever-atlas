import path from 'node:path';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import ExcelJS from 'exceljs';
import type { ExtractedSection } from '../domain';

function compact(text: string): string {
  return text.replace(/\u0000/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

async function extractPdf(buffer: Buffer): Promise<ExtractedSection[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
  const sections: ExtractedSection[] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = compact(
      content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' '),
    );
    if (text) sections.push({ locationType: 'page', locationValue: String(pageNumber), text });
  }
  return sections;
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
