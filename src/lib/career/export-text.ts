import { inflateRawSync } from 'node:zlib';

/** Minimal ZIP reader: enough for word/document.xml and the PDF text layer. */
function readZip(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let offset = buffer.length - 22;
  while (offset >= 0 && buffer.readUInt32LE(offset) !== 0x06054b50) offset -= 1;
  if (offset < 0) return entries;
  const count = buffer.readUInt16LE(offset + 10);
  let pointer = buffer.readUInt32LE(offset + 16);
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pointer + 10);
    const compressed = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localHeader = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8');
    const dataStart = localHeader + 30 + buffer.readUInt16LE(localHeader + 26) + buffer.readUInt16LE(localHeader + 28);
    const raw = buffer.subarray(dataStart, dataStart + compressed);
    entries.set(name, method === 0 ? raw : inflateRawSync(raw));
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function docxParagraphs(buffer: Buffer): string[] {
  const document = readZip(buffer).get('word/document.xml');
  if (!document) throw new Error('word/document.xml missing');
  // The whole document is one line of XML, so splitting on newlines returned the
  // markup itself. Paragraphs are <w:p>…</w:p>; the visible text is whatever the
  // <w:t> runs inside them hold, with tabs and breaks as whitespace.
  const xml = document.toString('utf8');
  const paragraphs: string[] = [];
  for (const match of xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    const body = match[1] ?? '';
    const parts: string[] = [];
    for (const run of body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
      parts.push(decodeXml(run[1] ?? ''));
    }
    if (/<w:tab\b/.test(body)) parts.push('\t');
    const line = parts.join('').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs;
}

export function docxText(buffer: Buffer): string {
  return docxParagraphs(buffer).join('\n');
}

/**
 * The PDF text layer, page by page, without the app's own import pipeline.
 * It is the same parser the reader uses, which is the point: the check must see
 * what a person copying text out of the file would see.
 */
export async function pdfPages(buffer: Buffer): Promise<string[]> {
  const mupdf = await import('mupdf');
  const document = mupdf.Document.openDocument(new Uint8Array(buffer), 'application/pdf');
  const pages: string[] = [];
  for (let index = 0; index < document.countPages(); index += 1) {
    const page = document.loadPage(index);
    pages.push(page.toStructuredText('preserve-whitespace').asText());
    page.destroy?.();
  }
  document.destroy?.();
  return pages;
}

export async function pdfText(buffer: Buffer): Promise<string> {
  return (await pdfPages(buffer)).join('\n');
}
