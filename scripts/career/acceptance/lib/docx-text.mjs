#!/usr/bin/env node
/**
 * Reads the text out of a .docx by walking its zip entries.
 *
 * There is no unzip on this machine and no zip library in the project, so this
 * parses the local file headers the format actually uses and inflates each
 * entry with zlib. Only the pieces the checks need are kept: paragraph text in
 * document order, which is also the order the reader sees.
 */
import { inflateRawSync } from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

/** Returns Map<name, Buffer> for every entry in the archive. */
export function readZip(buffer) {
  const entries = new Map();
  let end = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip archive');
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(cursor) !== CENTRAL) throw new Error('broken central directory');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    // The extra field and comment follow the name inside the central record.
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;

    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressed);
    entries.set(name, method === 0 ? raw : inflateRawSync(raw));
  }
  return entries;
}

const decodeXml = (xml) =>
  xml
    .replace(/<w:p\b[^>]*>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Paragraph list, in document order. */
export function docxParagraphs(buffer) {
  const entries = readZip(buffer);
  const document = entries.get('word/document.xml');
  if (!document) throw new Error('word/document.xml missing');
  return decodeXml(document.toString('utf8'))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function docxText(buffer) {
  return docxParagraphs(buffer).join('\n');
}

/** Raw word/document.xml, for checks that need styles rather than text. */
export function docxXml(buffer) {
  const entries = readZip(buffer);
  const document = entries.get('word/document.xml');
  if (!document) throw new Error('word/document.xml missing');
  return document.toString('utf8');
}
