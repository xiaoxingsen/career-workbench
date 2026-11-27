#!/usr/bin/env node
/**
 * Ticket 05 — what the files actually contain.
 *
 * Regenerates one final per job from the restored master, downloads both formats and reads
 * them back the way a reviewer would: the name and the contact lines, the section headings,
 * the body text, the order of the paragraphs, near-glyph radicals (⼯ instead of 工), the
 * replacement character, and the contrast of every colour the DOCX uses for small text.
 *
 * Usage:
 *   node scripts/career/acceptance/ticket05-files.mjs --base http://127.0.0.1:30593 \
 *     --out "交付/工单01-06/03_验收证据/05_Word与PDF成品"
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { docxXml, docxParagraphs } from './lib/docx-text.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const BASE = value('base', 'http://127.0.0.1:3100').replace(/\/$/, '');
const OUT = value('out', '交付/工单01-06/03_验收证据/05_Word与PDF成品');

const HEADINGS = ['个人信息', '个人简介', '专业技能', '工作经历', '实习经历', '项目经历', '教育背景', '科研经历', '奖项荣誉', '基本信息'];

const rows = [];
const record = (file, check, ok, detail = '') => {
  rows.push({ file, check, ok, detail });
  console.log(`${ok ? '✓' : '✗'} [${file}] ${check}${detail ? ` — ${detail}` : ''}`);
};

const luminance = (hex) => {
  const clean = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
};
const contrast = (a, b) => {
  const [bright, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (bright + 0.05) / (dark + 0.05);
};

const squash = (text) => text.replace(/\s/g, '');

const readColours = (xml) =>
  [...xml.matchAll(/<w:color [^>]*w:val="([0-9A-Fa-f]{6})"/g)].map((match) => `#${match[1].toUpperCase()}`);

const pdfPages = async (bytes) => {
  const { Document } = await import('mupdf');
  const document = Document.openDocument(bytes, 'application/pdf');
  const pages = [];
  for (let index = 0; index < document.countPages(); index += 1) {
    const text = document.loadPage(index).toStructuredText('preserve-whitespace').asText();
    pages.push(text);
  }
  return pages;
};

const run = async () => {
  mkdirSync(OUT, { recursive: true });
  const jobs = await (await fetch(`${BASE}/api/career/jobs`)).json();
  const masters = await (await fetch(`${BASE}/api/career/master`)).json();
  const headers = masters.facts.filter((fact) => fact.section === '基本信息' && !fact.archived && fact.confirmed);
  const email = (headers.find((fact) => fact.group === '邮箱')?.text ?? '').replace(/^邮箱[:：]\s*/, '');
  const name = (headers.find((fact) => fact.group === '姓名')?.text ?? '').replace(/^姓名[:：]\s*/, '');
  const phone = (headers.find((fact) => fact.group === '电话')?.text ?? '').replace(/^(电话|手机|联系电话)[:：]\s*/, '');

  for (const job of jobs) {
    const created = await fetch(`${BASE}/api/career/jobs/${job.id}/drafts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pages: 0, allowModel: false, allowProvisional: true }),
    });
    const draftBody = await created.json();
    if (created.status !== 201) {
      record(job.title, '生成稿件', false, `HTTP ${created.status} ${JSON.stringify(draftBody).slice(0, 120)}`);
      continue;
    }
    const draft = draftBody.draft ?? draftBody;
    const finalised = await fetch(`${BASE}/api/career/drafts/${draft.id}/final`, { method: 'POST' });
    const finalBody = await finalised.json();
    if (finalised.status !== 201) {
      record(job.title, '定稿', false, `HTTP ${finalised.status}`);
      continue;
    }
    const final = finalBody.final ?? finalBody;
    const label = job.company.replace(/（.*?）/g, '').replace(/[\\/:*?"<>|]/g, '_');

    for (const format of ['docx', 'pdf']) {
      const response = await fetch(`${BASE}/api/career/finals/${final.id}/download?format=${format}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const file = `${label}_${job.title}.${format}`;
      writeFileSync(join(OUT, file), bytes);
      record(file, '下载成功', response.status === 200 && bytes.length > 2000, `${bytes.length} 字节`);

      let text;
      let colours = [];
      if (format === 'docx') {
        const paragraphs = docxParagraphs(bytes);
        text = paragraphs.join('\n');
        colours = readColours(docxXml(bytes));
      } else {
        const pages = await pdfPages(bytes);
        text = pages.join('\n');
        record(file, 'PDF 页数', true, `${pages.length} 页`);
      }

      const body = squash(text);
      record(file, '姓名在文中', body.includes(squash(name)), name);
      record(file, '联系方式在文中', body.includes(squash(email)) || body.includes(squash(phone)), `${email} / ${phone}`);
      const foundHeadings = HEADINGS.filter((heading) => body.includes(heading));
      record(file, '小节标题可读', foundHeadings.length >= 4, foundHeadings.join('、'));
      record(file, '无近形部首', !/[\u2f00-\u2fdf]/.test(text), '康熙部首区未出现');
      record(file, '无替换字符', !text.includes('\uFFFD'), '未出现 U+FFFD');

      if (format === 'docx') {
        const ratios = [...new Set(colours)]
          .filter((colour) => !['#FFFFFF', '#000000'].includes(colour))
          .map((colour) => ({ colour, ratio: Number(contrast(colour, '#FFFFFF').toFixed(2)) }));
        const worst = ratios.sort((a, b) => a.ratio - b.ratio)[0];
        record(file, '文字色对比度 ≥ 4.5:1', !worst || worst.ratio >= 4.5, worst ? `最浅 ${worst.colour} ${worst.ratio}:1` : '无显式文字色');
      }

      // Order: the first bullets of the first experience must appear in that order in the file.
      const items = (final.content?.sections ?? []).find((section) => section.type === 'work_experience')?.content?.items ?? [];
      const bullets = (items[0]?.highlights ?? []).map((line) => squash(line).slice(0, 10));
      const positions = bullets.map((line) => body.indexOf(line));
      const inOrder = positions.every((at, index) => at >= 0 && (index === 0 || at > positions[index - 1]));
      record(file, '正文顺序与定稿一致', inOrder, positions.slice(0, 4).join(','));
    }
  }

  const passed = rows.filter((row) => row.ok).length;
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ base: BASE, rows, passed, total: rows.length }, null, 2));
  console.log(`\n${passed}/${rows.length} 通过 → ${join(OUT, 'report.json')}`);
  if (passed !== rows.length) process.exitCode = 1;
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
