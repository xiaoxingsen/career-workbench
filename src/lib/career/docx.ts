import { readZipEntries, ZipError } from './zip';
import type { DocLine, ParsedDocument } from './doc-lines';

/**
 * Local DOCX text extraction: paragraphs and tables in reading order, with the
 * style hints (bold, heading, list) that tell a section title from a bullet.
 *
 * Deliberately regex-based over `word/document.xml`. Word files here are a few
 * hundred kilobytes of flat XML, and the alternative is a new dependency, which
 * the frozen upstream lockfile does not allow.
 *
 * Two things make this harder than "walk the paragraphs":
 *
 *  1. Résumé templates are often built from absolutely positioned text boxes.
 *     Each one appears twice in the XML (`mc:Choice` and `mc:Fallback`), and
 *     their document order is the order they were drawn, not reading order.
 *     Fallbacks are dropped and boxes are sorted by an estimated vertical
 *     position: page-relative offsets are exact, paragraph-relative ones are
 *     placed at the running height of their anchor paragraph.
 *  2. Tables carry the education / experience grid in many Chinese résumés, so
 *     a row's cells are kept together as one line.
 */

const TOP_LEVEL =
  /<w:tbl>[\s\S]*?<\/w:tbl>|<mc:AlternateContent>[\s\S]*?<\/mc:AlternateContent>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>|<w:p\/>/g;
const ROW = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g;
const CELL = /<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g;
const PARAGRAPH = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>|<w:p\/>/g;
const TEXT_BOX = /<w:txbxContent>([\s\S]*?)<\/w:txbxContent>/g;

/** One text line-height in twips when Word does not say (`w:line` absent or `auto`). */
const DEFAULT_LINE_TWIPS = 260;
const TWIPS_TO_EMU = 635;
const A4_HEIGHT_EMU = 10692000;

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)));
}

interface ParagraphInfo {
  text: string;
  bold: boolean;
  headingLevel?: number;
  listItem: boolean;
}

function readParagraph(xml: string): ParagraphInfo {
  const style = /<w:pStyle w:val="([^"]+)"/.exec(xml)?.[1] ?? '';
  const headingMatch = /^(?:Heading|heading|标题)\s*([1-3])$/.exec(style);
  const styleId = /^[1-3]$/.test(style) ? style : '';
  let boldRuns = 0;
  let textRuns = 0;
  let text = '';
  for (const run of xml.matchAll(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g)) {
    // Tracked deletions are not what the author sees; skip them.
    const body = run[0].replace(/<w:delText[\s\S]*?<\/w:delText>/g, '');
    let runText = '';
    for (const piece of body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br(?:\s[^>]*)?\/>/g)) {
      if (piece[0] === '<w:tab/>') runText += '　';
      else if (piece[0].startsWith('<w:br')) runText += '\n';
      else runText += decodeEntities(piece[1]);
    }
    if (!runText.trim()) continue;
    text += runText;
    textRuns++;
    if (/<w:b(?:\s[^>]*)?\/>|<w:b(?:\s[^>]*)?>/.test(body) && !/<w:b w:val="(?:0|false)"/.test(body)) boldRuns++;
  }
  return {
    text: text.replace(/\u00a0/g, ' ').trim(),
    bold: textRuns > 0 && boldRuns === textRuns,
    headingLevel: headingMatch ? Number(headingMatch[1]) : styleId === '' ? undefined : Number(styleId),
    listItem: /<w:numPr>/.test(xml),
  };
}

/** Height of a body paragraph in EMU, as Word would lay it out with one line of text. */
function paragraphHeightEmu(paragraphXml: string): number {
  const spacing = /<w:spacing[^>]*>/.exec(paragraphXml)?.[0] ?? '';
  const attribute = (name: string) => new RegExp(`w:${name}="(-?\\d+)"`).exec(spacing)?.[1];
  const line = attribute('line');
  const rule = new RegExp('w:lineRule="([^"]+)"').exec(spacing)?.[1];
  const before = Number(attribute('before') ?? 0);
  const after = Number(attribute('after') ?? 0);
  const lineTwips = line && (rule === 'exact' || rule === 'atLeast') ? Number(line) : DEFAULT_LINE_TWIPS;
  return (Math.max(lineTwips, 0) + before + after) * TWIPS_TO_EMU;
}

interface Placed {
  y: number;
  x: number;
  lines: DocLine[];
  order: number;
}

export function parseDocx(bytes: Buffer): ParsedDocument {
  let documentXml: string;
  try {
    const entries = readZipEntries(bytes);
    const part = entries.get('word/document.xml');
    if (!part) throw new ZipError('不是 Word 文档（缺少 word/document.xml）');
    documentXml = part.toString('utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { lines: [], warnings: [`DOCX 无法读取：${reason}。旧版 .doc 请另存为 .docx 后再导入`] };
  }

  const bodyStart = documentXml.indexOf('<w:body>');
  // Fallback duplicates every text box; keeping only mc:Choice halves the text.
  const body = documentXml.slice(bodyStart >= 0 ? bodyStart : 0).replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');

  const placed: Placed[] = [];
  const warnings: string[] = [];
  let paragraphIndex = 0;
  let tableIndex = 0;
  let order = 0;
  let pageBase = 0;
  let cursorY = 0;
  let textBoxCount = 0;

  const push = (line: Omit<DocLine, 'location'> & { location: string }) => {
    placed.push({ y: cursorY, x: 0, lines: [line], order: order++ });
  };

  for (const part of body.matchAll(TOP_LEVEL)) {
    const chunk = part[0];

    if (chunk.startsWith('<w:tbl>')) {
      tableIndex++;
      const tableY = cursorY;
      let rowIndex = 0;
      for (const row of chunk.matchAll(ROW)) {
        rowIndex++;
        const cells: string[] = [];
        for (const cell of row[0].matchAll(CELL)) {
          const texts: string[] = [];
          for (const paragraph of cell[0].matchAll(PARAGRAPH)) {
            const info = readParagraph(paragraph[0]);
            if (info.text) texts.push(info.text);
          }
          cells.push(texts.join(' / '));
        }
        const text = cells.filter((cell) => cell.trim()).join(' | ');
        if (!text.trim()) continue;
        placed.push({
          y: tableY,
          x: 0,
          lines: [{ text, location: `表格 ${tableIndex} 第 ${rowIndex} 行`, cells }],
          order: order++,
        });
      }
      // A table of n rows takes at least n lines; enough to keep what follows below it.
      cursorY = tableY + Math.max(rowIndex, 1) * DEFAULT_LINE_TWIPS * TWIPS_TO_EMU;
      continue;
    }

    const isBox = chunk.startsWith('<mc:AlternateContent');
    const height = paragraphHeightEmu(chunk);
    if (/<w:br w:type="page"\/>|<w:pageBreakBefore\/>/.test(chunk) && cursorY > pageBase) {
      pageBase = Math.ceil(cursorY / A4_HEIGHT_EMU) * A4_HEIGHT_EMU;
      cursorY = pageBase;
    }
    paragraphIndex++;
    if (!isBox) {
      const info = readParagraph(chunk);
      if (info.text) {
        push({
          // A line break inside a paragraph is kept as a wide gap, so a section
          // title printed on the first line can still be told from its text.
          text: info.text.replace(/\n/g, '  ').replace(/[ \t]{2,}/g, '  ').trim(),
          location: `第 ${paragraphIndex} 段`,
          bold: info.bold,
          headingLevel: info.headingLevel,
          listItem: info.listItem,
        });
      }
      cursorY += height;
      continue;
    }

    // Text boxes: one AlternateContent may hold a Choice drawing with one box.
    for (const anchor of chunk.matchAll(/<wp:(?:anchor|inline)[^>]*>[\s\S]*?(?=<wp:(?:anchor|inline)[^>]*>|$)/g)) {
      const drawing = anchor[0];
      const boxes = [...drawing.matchAll(TEXT_BOX)];
      if (boxes.length === 0) continue;
      const vertical = /<wp:positionV relativeFrom="([^"]+)">\s*(?:<wp:align>[^<]*<\/wp:align>|<wp:posOffset>(-?\d+)<\/wp:posOffset>)/.exec(drawing);
      const horizontal = /<wp:positionH relativeFrom="([^"]+)">\s*(?:<wp:align>[^<]*<\/wp:align>|<wp:posOffset>(-?\d+)<\/wp:posOffset>)/.exec(drawing);
      const vFrom = vertical?.[1] ?? 'paragraph';
      const vOffset = Number(vertical?.[2] ?? 0);
      const x = Number(horizontal?.[2] ?? 0);
      const y =
        vFrom === 'page' ? pageBase + vOffset
        : vFrom === 'margin' ? pageBase + vOffset
        : cursorY + vOffset;

      const lines: DocLine[] = [];
      for (const box of boxes) {
        let boxParagraph = 0;
        textBoxCount++;
        for (const paragraph of box[1].matchAll(PARAGRAPH)) {
          boxParagraph++;
          const info = readParagraph(paragraph[0]);
          if (!info.text) continue;
          lines.push({
            text: info.text.replace(/\n/g, ' ').trim(),
            location: `文本框 ${textBoxCount} 第 ${boxParagraph} 段`,
            bold: info.bold,
            headingLevel: info.headingLevel,
            listItem: info.listItem,
          });
        }
      }
      if (lines.length > 0) placed.push({ y, x, lines, order: order++ });
    }
    // Box paragraphs are empty spacers in the body; they still advance the cursor.
    cursorY += height;
  }

  // Reading order: top to bottom, then left to right. `order` keeps ties stable.
  placed.sort((a, b) => a.y - b.y || a.x - b.x || a.order - b.order);
  const lines = placed.flatMap((item) => item.lines);

  if (lines.length === 0) warnings.push('DOCX 中没有可提取的文字');
  if (textBoxCount > 0) {
    warnings.push(`这份文档由 ${textBoxCount} 个文本框拼成，段落顺序按位置估算，请在预览中核对标题归属`);
  }
  return { lines, warnings };
}
