/**
 * Native PDF-to-image resume exporter powered by `mupdf`.
 *
 * Used for platforms like BOSS Zhipin where sending a crisp resume image
 * directly in chat improves reply rates, without requiring external tools.
 * Dynamically imports `mupdf` and always destroys native handles in `finally`.
 */

type MupdfModule = typeof import('mupdf');

let loaded: Promise<MupdfModule> | null = null;

function loadMupdf(): Promise<MupdfModule> {
  if (!loaded) loaded = import('mupdf');
  return loaded;
}

export interface ImageResumeOptions {
  format?: 'png' | 'jpg';
  scale?: number;
  quality?: number;
  maxPages?: number;
}

export interface RenderedImageResume {
  bytes: Buffer;
  pageCount: number;
  width: number;
  height: number;
}

function encodePixmap(
  pixmap: import('mupdf').Pixmap,
  format: 'png' | 'jpg',
  quality: number,
): Buffer {
  const raw = format === 'jpg' ? pixmap.asJPEG(quality) : pixmap.asPNG();
  return Buffer.from(raw);
}

/**
 * Renders a PDF buffer to a single PNG or JPEG image.
 * Multi-page PDFs (up to `maxPages`, default 6) are stitched vertically into one long image.
 */
export async function renderPdfToImage(
  pdfBytes: Buffer,
  options: ImageResumeOptions = {},
): Promise<RenderedImageResume> {
  const format = options.format === 'jpg' ? 'jpg' : 'png';
  const scale = options.scale ?? 2;
  const quality = options.quality ?? 92;
  const maxPages = Math.max(1, Math.min(options.maxPages ?? 6, 10));

  const mupdf = await loadMupdf();
  const doc = mupdf.Document.openDocument(new Uint8Array(pdfBytes), 'application/pdf');
  const pagePixmaps: import('mupdf').Pixmap[] = [];
  let stitched: import('mupdf').Pixmap | null = null;

  try {
    const totalPages = doc.countPages();
    if (totalPages === 0) {
      throw new Error('PDF 文件没有可渲染的页面');
    }
    const renderCount = Math.min(totalPages, maxPages);
    const matrix = mupdf.Matrix.scale(scale, scale);

    for (let i = 0; i < renderCount; i++) {
      const page = doc.loadPage(i);
      try {
        const pm = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
        pagePixmaps.push(pm);
      } finally {
        page.destroy();
      }
    }

    if (pagePixmaps.length === 1) {
      const only = pagePixmaps[0];
      return {
        bytes: encodePixmap(only, format, quality),
        pageCount: totalPages,
        width: only.getWidth(),
        height: only.getHeight(),
      };
    }

    const maxWidth = Math.max(...pagePixmaps.map((pm) => pm.getWidth()));
    const totalHeight = pagePixmaps.reduce((sum, pm) => sum + pm.getHeight(), 0);

    try {
      stitched = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, maxWidth, totalHeight], false);
      stitched.clear(255);
      const dstPixels = stitched.getPixels();
      const dstStride = stitched.getStride();
      let yOffset = 0;

      for (const pm of pagePixmaps) {
        const srcPixels = pm.getPixels();
        const srcStride = pm.getStride();
        const h = pm.getHeight();
        const copyWidth = Math.min(srcStride, dstStride);
        for (let row = 0; row < h; row++) {
          const srcStart = row * srcStride;
          const dstStart = (yOffset + row) * dstStride;
          dstPixels.set(srcPixels.subarray(srcStart, srcStart + copyWidth), dstStart);
        }
        yOffset += h;
      }

      return {
        bytes: encodePixmap(stitched, format, quality),
        pageCount: totalPages,
        width: maxWidth,
        height: totalHeight,
      };
    } catch {
      const first = pagePixmaps[0];
      return {
        bytes: encodePixmap(first, format, quality),
        pageCount: totalPages,
        width: first.getWidth(),
        height: first.getHeight(),
      };
    }
  } finally {
    stitched?.destroy();
    for (const pm of pagePixmaps) {
      pm.destroy();
    }
    doc.destroy();
  }
}
