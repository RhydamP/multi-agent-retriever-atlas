import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  extractDocument,
  isHighlyGarbledText,
  linesFromPositionedItems,
  removeRepeatedPageMargins,
  repairPdfText,
} from './extract';

async function minimalDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word launch plan</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('document extraction', () => {
  it('extracts TXT and Markdown sections', async () => {
    expect((await extractDocument('notes.txt', Buffer.from('Hello local RAG')))[0].text).toContain('local RAG');
    expect((await extractDocument('notes.md', Buffer.from('# Heading')))[0].locationType).toBe('section');
  });

  it('extracts Word text', async () => {
    expect((await extractDocument('plan.docx', await minimalDocx()))[0].text).toContain('Word launch plan');
  });

  it('preserves PowerPoint slide metadata', async () => {
    const zip = new JSZip();
    zip.file('ppt/slides/slide1.xml', `<p:sld xmlns:p="p" xmlns:a="a"><a:t>Launch slide</a:t></p:sld>`);
    const sections = await extractDocument('deck.pptx', await zip.generateAsync({ type: 'nodebuffer' }));
    expect(sections[0]).toMatchObject({ locationType: 'slide', locationValue: '1', text: 'Launch slide' });
  });

  it('preserves spreadsheet sheet names', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Finance');
    sheet.addRows([['Budget'], [50000]]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    expect((await extractDocument('budget.xlsx', buffer))[0]).toMatchObject({ locationType: 'sheet', locationValue: 'Finance' });
  });

  it('preserves PDF page numbers', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage().drawText('First page fact', { x: 40, y: 700, font });
    pdf.addPage().drawText('Second page fact', { x: 40, y: 700, font });
    const sections = await extractDocument('facts.pdf', Buffer.from(await pdf.save()));
    expect(sections.map(({ locationValue }) => locationValue)).toEqual(['1', '2']);
    expect(sections[1].text).toContain('Second page fact');
  });

  it('flags strongly corrupted extraction without rejecting normal Unicode Hindi', () => {
    expect(isHighlyGarbledText('यह एक सामान्य यूनिकोड हिंदी दस्तावेज़ है। '.repeat(5))).toBe(false);
    expect(isHighlyGarbledText(`Readable start ${'\uFFFD'.repeat(20)} corrupted legacy text`.repeat(5))).toBe(true);
    expect(isHighlyGarbledText('dk;Z ;kstuk ftlds dks izfr fuxjkuh vkSj ¼ legacy encoded Hindi ½'.repeat(3))).toBe(true);
  });

  it('reconstructs lines by visual coordinates instead of PDF object order', () => {
    const lines = linesFromPositionedItems([
      { text: 'world', x: 52, y: 700, width: 30, height: 10, hasEol: false },
      { text: 'Second line', x: 10, y: 680, width: 60, height: 10, hasEol: true },
      { text: 'Hello', x: 10, y: 700, width: 28, height: 10, hasEol: false },
    ]);
    expect(lines).toEqual(['Hello world', 'Second line']);
  });

  it('removes repeated headers and footers while preserving page content', () => {
    expect(removeRepeatedPageMargins([
      ['Report 2026', 'First page content', 'Page 1'],
      ['Report 2026', 'Second page content', 'Page 2'],
      ['Report 2026', 'Third page content', 'Page 3'],
    ])).toEqual([
      ['First page content'],
      ['Second page content'],
      ['Third page content'],
    ]);
  });

  it('repairs common broken PDF ligatures', () => {
    expect(repairPdfText('arti " cially con # uence o ! ers')).toBe('artificially confluence offers');
  });
});
