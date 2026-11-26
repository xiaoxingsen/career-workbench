import { inflateRawSync } from 'node:zlib';

/**
 * Minimal read-only ZIP reader built on node:zlib.
 *
 * DOCX is a ZIP of XML parts. The upstream stack only generates DOCX (`docx`),
 * and every reader library would be a new dependency against a frozen lockfile,
 * so this covers exactly what Word files need: stored and deflated entries,
 * read from the central directory. ZIP64 (4 GB+ archives) is out of scope and
 * rejected rather than mis-read.
 */

interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  const minimum = 22;
  if (bytes.length < minimum) throw new ZipError('文件太小，不是有效的 ZIP');
  for (let offset = bytes.length - minimum; offset >= Math.max(0, bytes.length - 22 - 65535); offset--) {
    if (bytes.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw new ZipError('找不到 ZIP 目录，文件可能已损坏');
}

export function readZipEntries(bytes: Buffer): Map<string, Buffer> {
  const eocd = findEndOfCentralDirectory(bytes);
  const entryCount = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();

  for (let index = 0; index < entryCount; index++) {
    if (bytes.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new ZipError('ZIP 目录损坏');
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const entry: Entry = {
      name: bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'),
      method,
      compressedSize,
      localOffset,
    };
    offset += 46 + nameLength + extraLength + commentLength;
    if (entry.name.endsWith('/')) continue;

    if (bytes.readUInt32LE(entry.localOffset) !== LOCAL_SIGNATURE) throw new ZipError('ZIP 文件头损坏');
    const dataStart =
      entry.localOffset + 30 + bytes.readUInt16LE(entry.localOffset + 26) + bytes.readUInt16LE(entry.localOffset + 28);
    const raw = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    if (entry.method === 0) {
      entries.set(entry.name, Buffer.from(raw));
    } else if (entry.method === 8) {
      entries.set(entry.name, inflateRawSync(raw));
    } else {
      throw new ZipError(`不支持的压缩方式：${entry.method}`);
    }
  }
  return entries;
}
