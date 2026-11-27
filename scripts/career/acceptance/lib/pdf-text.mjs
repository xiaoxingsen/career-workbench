/**
 * Reads the text back out of a PDF without going through the app's own code.
 *
 * Two engines are used on purpose: mupdf's structured text (what a reader sees)
 * and a plain per-page text dump (what a search box would index).
 */
export async function pdfPages(buffer) {
  const mupdf = await import('mupdf');
  const doc = mupdf.Document.openDocument(new Uint8Array(buffer), 'application/pdf');
  const pages = [];
  for (let index = 0; index < doc.countPages(); index += 1) {
    const page = doc.loadPage(index);
    const structured = page.toStructuredText('preserve-whitespace').asText();
    pages.push(structured);
    page.destroy?.();
  }
  doc.destroy?.();
  return pages;
}

export async function pdfParagraphs(buffer) {
  const pages = await pdfPages(buffer);
  return pages
    .join('\n')
    .split(/\n{2,}/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);
}

export async function pdfPlain(buffer) {
  return (await pdfPages(buffer)).join('\n');
}
