#!/usr/bin/env node
/**
 * Reads the text layer out of an exported PDF and says what a recruiter's search
 * box would find. A PDF whose glyphs extract as Kangxi radicals (U+2F00–U+2FDF,
 * e.g. ⼯ for 工) looks fine but cannot be searched or copied.
 *
 *   node scripts/career/acceptance/pdf-text-check.mjs <file.pdf> [...more.pdf]
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const RADICALS = /[\u2f00-\u2fdf]/g;
const WANTED = ['个人简介', '专业技能', '工作经历', '项目经历', '教育背景'];

const main = async () => {
  const files = process.argv.slice(2).map((file) => resolve(file));
  if (files.length === 0) {
    console.error('用法：node scripts/career/acceptance/pdf-text-check.mjs <file.pdf>');
    process.exit(2);
  }
  const mupdf = await import('mupdf');
  let failures = 0;
  for (const file of files) {
    const doc = mupdf.Document.openDocument(readFileSync(file), 'application/pdf');
    const count = doc.countPages();
    let text = '';
    for (let page = 0; page < count; page += 1) {
      const pdfPage = doc.loadPage(page);
      text += pdfPage.toStructuredText('preserve-whitespace').asText();
    }
    const radicals = text.match(RADICALS) ?? [];
    const missing = WANTED.filter((word) => !text.includes(word));
    const ok = missing.length === 0 && radicals.length === 0;
    console.log(`${ok ? '✓' : '✗'} ${file}`);
    console.log(`  页数 ${count} · 提取字符 ${text.length} · 康熙部首 ${radicals.length}`);
    if (radicals.length > 0) console.log(`  部首样例：${[...new Set(radicals)].slice(0, 10).join(' ')}`);
    if (missing.length > 0) console.log(`  搜不到：${missing.join(' ')}`);
    // A company or school name is what a recruiter searches for most.
    const firstLine = text.split('\n').map((line) => line.trim()).find((line) => line.length > 6) ?? '';
    console.log(`  首行文本：${firstLine.slice(0, 60)}`);
    if (!ok) failures += 1;
  }
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
