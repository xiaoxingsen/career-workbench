import { readZipEntries } from './zip';
import type { VaultUploadRole } from './vault-classify';

export { classifyVaultFile, type VaultUploadRole } from './vault-classify';

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function cleanExtractedText(raw: string): string {
  const lines = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((ln) => ln.replace(/[ \t]+/g, ' ').trim());
  const out: string[] = [];
  let prevBlank = false;
  for (const ln of lines) {
    if (!ln) {
      if (!prevBlank && out.length > 0) out.push('');
      prevBlank = true;
    } else {
      out.push(ln);
      prevBlank = false;
    }
  }
  return out.join('\n').trim();
}

function extractDrawingParagraphs(xml: string): string[] {
  const lines: string[] = [];
  for (const pMatch of xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)) {
    const pieces: string[] = [];
    for (const tMatch of pMatch[1].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
      const decoded = decodeXmlEntities(tMatch[1]);
      if (decoded) pieces.push(decoded);
    }
    const line = pieces.join('').replace(/\s+/g, ' ').trim();
    if (line) lines.push(line);
  }
  return lines;
}

/** Extracts per-slide text and speaker notes from a `.pptx` OpenXML archive. */
export function parsePptxText(bytes: Buffer): { text: string; slideCount: number; warnings: string[] } {
  const entries = readZipEntries(bytes);
  const warnings: string[] = [];
  const slides: Array<{ index: number; key: string }> = [];

  for (const key of entries.keys()) {
    const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(key);
    if (m) slides.push({ index: Number(m[1]), key });
  }
  slides.sort((a, b) => a.index - b.index);

  if (slides.length === 0) {
    warnings.push('未在 PPTX 中找到幻灯片正文 XML，请确认文件未加密或损坏。');
    return { text: '', slideCount: 0, warnings };
  }

  const sections: string[] = [];
  for (const slide of slides) {
    const slideXml = entries.get(slide.key)?.toString('utf8') ?? '';
    const slideLines = extractDrawingParagraphs(slideXml);
    const notesKey = `ppt/notesSlides/notesSlide${slide.index}.xml`;
    const notesXml = entries.get(notesKey)?.toString('utf8') ?? '';
    const notesLines = notesXml
      ? extractDrawingParagraphs(notesXml).filter((ln) => !/^\d+$/.test(ln))
      : [];

    if (slideLines.length === 0 && notesLines.length === 0) continue;
    const block = [`## Slide ${slide.index}`, ...slideLines.map((ln) => `- ${ln}`)];
    if (notesLines.length > 0) {
      block.push('', `演讲备注：${notesLines.join(' ')}`);
    }
    sections.push(block.join('\n'));
  }

  const text = cleanExtractedText(sections.join('\n\n'));
  if (!text) {
    warnings.push('PPTX 幻灯片未提取到可读文字（可能全部为图片内容）。');
  }
  return { text, slideCount: slides.length, warnings };
}

function colIndexFromRef(cellRef: string): number {
  const m = /^([A-Za-z]+)/.exec(cellRef);
  if (!m) return -1;
  let idx = 0;
  for (const ch of m[1].toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const siMatch of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
    const parts: string[] = [];
    for (const tMatch of siMatch[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    out.push(parts.join(''));
  }
  return out;
}

/** Extracts worksheets into readable Markdown tables from a `.xlsx` OpenXML archive. */
export function parseXlsxText(bytes: Buffer): { text: string; sheetCount: number; warnings: string[] } {
  const entries = readZipEntries(bytes);
  const warnings: string[] = [];

  const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
  const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : [];

  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';

  const relMap = new Map<string, string>();
  if (relsXml) {
    for (const rel of relsXml.matchAll(/<Relationship\b([^>]+)\/?>/g)) {
      const attrs = rel[1];
      const id = /\bId="([^"]+)"/.exec(attrs)?.[1] ?? '';
      let target = (/\bTarget="([^"]+)"/.exec(attrs)?.[1] ?? '').replace(/^\/+/, '');
      if (target && !target.startsWith('xl/')) target = `xl/${target}`;
      if (id && target) relMap.set(id, target);
    }
  }

  const sheets: Array<{ name: string; path: string }> = [];
  if (workbookXml) {
    for (const sh of workbookXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
      const attrs = sh[1];
      const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(attrs)?.[1] ?? 'Sheet');
      const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1] ?? '';
      const target = relMap.get(rid) ?? '';
      if (target && entries.has(target)) {
        sheets.push({ name, path: target });
      }
    }
  }

  if (sheets.length === 0) {
    const fallbackPaths = [...entries.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const p of fallbackPaths) {
      sheets.push({ name: p.replace(/^.*\//, '').replace(/\.xml$/i, ''), path: p });
    }
  }

  if (sheets.length === 0) {
    warnings.push('未在 XLSX 中找到工作表内容。');
    return { text: '', sheetCount: 0, warnings };
  }

  const sections: string[] = [];
  for (const sheet of sheets) {
    const sheetXml = entries.get(sheet.path)?.toString('utf8') ?? '';
    const rows: string[][] = [];

    for (const rowMatch of sheetXml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
      const cellMap = new Map<number, string>();
      let maxCol = -1;

      for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cellMatch[1];
        const body = cellMatch[2] ?? '';
        const ref = /\br="([^"]+)"/.exec(attrs)?.[1] ?? '';
        let col = colIndexFromRef(ref);
        if (col < 0) col = maxCol + 1;
        const cType = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? '';

        let val = '';
        if (cType === 'inlineStr') {
          const parts: string[] = [];
          for (const tMatch of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) {
            parts.push(decodeXmlEntities(tMatch[1]));
          }
          val = parts.join('');
        } else {
          const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body);
          const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          if (cType === 's' && /^\d+$/.test(rawV)) {
            const idx = Number(rawV);
            val = sharedStrings[idx] ?? rawV;
          } else {
            val = rawV;
          }
        }

        const cleanCell = val.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
        if (cleanCell) {
          cellMap.set(col, cleanCell);
          if (col > maxCol) maxCol = col;
        }
      }

      if (cellMap.size > 0 && maxCol >= 0) {
        const cappedCol = Math.min(maxCol, 24);
        const rowArr: string[] = [];
        for (let c = 0; c <= cappedCol; c += 1) {
          rowArr.push(cellMap.get(c) ?? '');
        }
        rows.push(rowArr);
        if (rows.length >= 250) break;
      }
    }

    if (rows.length === 0) continue;
    const colCount = Math.max(...rows.map((r) => r.length));
    const normRows = rows.map((r) => [...r, ...Array(Math.max(0, colCount - r.length)).fill('')]);
    const lines = [
      `## Sheet: ${sheet.name}`,
      '',
      `| ${normRows[0].join(' | ')} |`,
      `| ${Array(colCount).fill('---').join(' | ')} |`,
      ...normRows.slice(1).map((r) => `| ${r.join(' | ')} |`),
    ];
    sections.push(lines.join('\n'));
  }

  const text = cleanExtractedText(sections.join('\n\n'));
  if (!text) {
    warnings.push('XLSX 工作表中未检测到有效文本单元格。');
  }
  return { text, sheetCount: sheets.length, warnings };
}
