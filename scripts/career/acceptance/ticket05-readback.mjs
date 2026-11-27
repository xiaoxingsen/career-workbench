#!/usr/bin/env node
/**
 * Ticket 05: read the delivered files back with the app's own checker.
 *
 * Point it at a running candidate (`--base`) and it downloads every final's
 * DOCX and PDF, compares each against the frozen version and writes a report.
 * The unit tests in src/lib/career/file-check.test.ts cover the six failure
 * shapes (wrong contact, dropped sentence, reversed order, duplicated sentence,
 * heading printed as an image, corrupt file).
 *
 * Usage: node scripts/career/acceptance/ticket05-readback.mjs --base http://127.0.0.1:30595 --out <dir>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1] ?? fallback;
};
const BASE = arg('base', 'http://127.0.0.1:30595').replace(/\/$/, '');
const OUT = arg('out', '交付/工单01-06_第四轮返工/data/ticket05');

async function json(path) {
  const response = await fetch(`${BASE}${path}`);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) };
}

async function download(finalId, format) {
  const response = await fetch(`${BASE}/api/career/finals/${finalId}/download?format=${format}`);
  if (!response.ok) throw new Error(`download ${format} ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const finals = (await json('/api/career/finals')).body;
mkdirSync(OUT, { recursive: true });
const rows = [];
let failed = 0;

for (const item of finals) {
  const label = `${item.company} / ${item.title} / v${item.version}`;
  const check = await json(`/api/career/finals/${item.id}/check`);
  const docx = await download(item.id, 'docx');
  const pdf = await download(item.id, 'pdf');
  writeFileSync(join(OUT, `${item.id}.docx`), docx);
  writeFileSync(join(OUT, `${item.id}.pdf`), pdf);
  const checks = check.body.checks ?? [];
  const ok = check.status === 200 && checks.every((entry) => entry.ok && entry.radicals === 0 && entry.replacementChars === 0);
  if (!ok) failed += 1;
  rows.push({
    finalId: item.id,
    label,
    pages: item.pageCount,
    docx: { bytes: docx.length },
    pdf: { bytes: pdf.length },
    checks: checks.map((entry) => ({ format: entry.format, ok: entry.ok, radicals: entry.radicals, replacementChars: entry.replacementChars, findings: entry.findings })),
  });
  console.log(`${ok ? '✓' : '✗'} ${label} — DOCX ${docx.length} / PDF ${pdf.length}${checks.length ? '' : ' (没有检查结果)'}`);
  for (const entry of checks) {
    for (const finding of entry.findings ?? []) console.log(`    ${entry.format} ${finding.field}：${finding.problem}`);
  }
}

writeFileSync(join(OUT, 'report.json'), JSON.stringify({ base: BASE, rows }, null, 2));
console.log(`\n${finals.length - failed}/${finals.length} 份定稿的文件与冻结版本一致`);
if (failed > 0) process.exitCode = 1;
