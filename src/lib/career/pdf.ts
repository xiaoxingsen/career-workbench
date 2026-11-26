import type { DocLine, ParsedDocument } from './doc-lines';

/** A page with fewer readable characters than this is treated as a scan, not as a text PDF. */
const SCANNED_PAGE_THRESHOLD = 20;

type MupdfModule = typeof import('mupdf');

let loaded: Promise<MupdfModule> | null = null;

// Dynamic on purpose: mupdf is an ES module with top-level await, and the same
// code runs under the Next bundler, vitest and tsx. Upstream loads it the same way.
function loadMupdf(): Promise<MupdfModule> {
  if (!loaded) loaded = import('mupdf');
  return loaded;
}

interface PdfLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  bold: boolean;
}

/** Collapses layout spacing but keeps the characters exactly as printed. */
function tidy(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

/**
 * Join two printed line fragments. Chinese text wraps mid-sentence, so a line
 * that simply ran out of width continues the previous one without a space.
 */
function joinWrapped(previous: string, next: string): string {
  const space = /[A-Za-z0-9)]$/.test(previous) && /^[A-Za-z0-9(]/.test(next) ? ' ' : '';
  return previous + space + next;
}

function endsSentence(text: string): boolean {
  return /[。；;！？!?：:]$/.test(text) || /[。；;！？!?]$/.test(text.replace(/[”）」』]\s*$/, ''));
}

const BULLET = /^[⚫•·▪■●◆\-\*◦‣]\s*/;

/**
 * Turns positioned lines into reading-order paragraphs.
 *
 * PDF has no notion of a paragraph, so layout facts stand in for it:
 *  - a bullet glyph on the same row (compared by vertical centre; the glyph
 *    sits a few points lower than its text) starts one;
 *  - a fragment on the same row as the one before it is a second column;
 *  - a fragment under an unfinished line is that line wrapped when the line
 *    above ran almost the full width (and the fragment is not a new "label："
 *    item), or when the fragment is indented past it;
 *  - anything else is a new paragraph, so two short lines never run together.
 * Anything else is a new paragraph, so two short lines never run together.
 */
function toParagraphs(lines: PdfLine[], bulletRows: number[], fullWidth: number): string[] {
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const centre = raw.y + raw.height / 2;
    const bullet = BULLET.test(raw.text) || bulletRows.some((y) => Math.abs(y - centre) < 4);
    const text = raw.text.replace(BULLET, '');
    if (!text) continue;
    const above = lines[index - 1];
    const previous = out[out.length - 1];
    if (!bullet && above !== undefined && Math.abs(raw.y - above.y) < 2 && previous !== undefined && previous !== '') {
      out[out.length - 1] = joinWrapped(previous, '　' + text);
      continue;
    }
    const closeAbove = above !== undefined && raw.y - above.y < Math.max(raw.height, 4) * 1.8;
    const indentedPastAbove = above !== undefined && raw.x - above.x > 8 && raw.x - above.x < 120;
    // Near-full-width means within a few characters of the widest line; a long
    // heading (its own paragraph) falls short of that.
    const longAbove = (above?.width ?? 0) >= fullWidth * 0.93;
    const labelledStart = /^[^\s：:]{2,10}[：:]/.test(text);
    const wrappedAfter = longAbove && !(labelledStart && !indentedPastAbove) || indentedPastAbove;
    const continues =
      !bullet && previous !== undefined && previous !== '' && closeAbove && wrappedAfter && !endsSentence(previous);
    if (continues) out[out.length - 1] = joinWrapped(previous, text);
    else out.push(text);
  }
  return out;
}

export async function parsePdf(bytes: Buffer): Promise<ParsedDocument> {
  let document: import('mupdf').Document | null = null;
  try {
    const mupdf = await loadMupdf();
    document = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf');
    const count = document.countPages();
    const lines: ParsedDocument['lines'] = [];
    const warnings: string[] = [];
    const scannedPages: number[] = [];
    let multiColumn = false;

    for (let index = 0; index < count; index++) {
      const page = document.loadPage(index);
      const [, , pageWidth] = page.getBounds();
      const structured = JSON.parse(page.toStructuredText().asJSON()) as {
        blocks: { type: string; bbox: { x: number; y: number; w: number; h: number }; lines?: { text: string; bbox: { x: number; y: number; w: number; h: number }; font?: { name: string } }[] }[];
      };
      page.destroy();

      const pageLines: PdfLine[] = [];
      for (const block of structured.blocks) {
        if (block.type !== 'text' || !block.lines) continue;
        for (const line of block.lines) {
          // One mupdf "line" can hold several visual rows separated by newlines.
          const rows = line.text.split(/\r?\n/);
          rows.forEach((row, rowIndex) => {
            const text = tidy(row);
            if (!text) return;
            pageLines.push({
              text,
              x: line.bbox.x,
              y: line.bbox.y + rowIndex * line.bbox.h,
              width: line.bbox.w,
              height: line.bbox.h,
              bold: /bold|heavy|black/i.test(line.font?.name ?? ''),
            });
          });
        }
      }
      const readable = pageLines.join('').replace(/\s/g, '').length;
      if (readable < SCANNED_PAGE_THRESHOLD) {
        scannedPages.push(index + 1);
        continue;
      }

      const middle = pageWidth / 2;
      const narrow = pageLines.filter((line) => line.x + line.width < middle + 10).length;
      const rightSide = pageLines.filter((line) => line.x >= middle - 10).length;
      const twoColumns = narrow >= 3 && rightSide >= 3 && narrow + rightSide >= pageLines.length * 0.8;
      if (twoColumns) multiColumn = true;

      // Bullet glyphs are often drawn a fraction of a point lower than their text,
      // which would sort them behind it. Keep their row instead of the glyph.
      const bulletRows = pageLines
        .filter((line) => BULLET.test(line.text) && !line.text.replace(BULLET, ''))
        .map((line) => line.y + line.height / 2);
      const rows = pageLines.filter((line) => line.text.replace(BULLET, '') !== '');
      const column = (line: PdfLine) => (twoColumns && line.x >= middle - 10 ? 1 : 0);
      rows.sort((a, b) => column(a) - column(b) || a.y - b.y || a.x - b.x);
      const widths = rows.map((line) => line.width).sort((a, b) => a - b);
      // The widest line on the page: a wrapped line is nearly as wide as this.
      const fullWidth = Math.max(widths[widths.length - 1] ?? 0, 1);
      for (const text of toParagraphs(rows, bulletRows, fullWidth)) {
        lines.push({ text, location: `第 ${index + 1} 页` });
      }
    }

    if (multiColumn) warnings.push('版面是多栏排版，已按「先左栏、后右栏」还原段落顺序，请在预览中核对');
    if (scannedPages.length > 0) {
      warnings.push(
        `第 ${scannedPages.join('、')} 页没有可提取的文字，可能是扫描件或图片。` +
          '文字识别需要在设置中配置模型后重新导入，或把内容粘贴为文本',
      );
    }
    if (lines.length === 0 && scannedPages.length === 0) warnings.push('PDF 中没有可提取的文字');
    return { lines, warnings };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { lines: [], warnings: [`PDF 无法读取：${reason}`] };
  } finally {
    document?.destroy();
  }
}

/** Page count of a rendered PDF, used to report the real pagination of a draft. */
export async function countPdfPages(bytes: Buffer): Promise<number> {
  const mupdf = await loadMupdf();
  const document = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf');
  try {
    return document.countPages();
  } finally {
    document.destroy();
  }
}
