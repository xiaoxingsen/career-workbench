#!/usr/bin/env node
/**
 * Ticket 04: the project order the user picked has to survive into both files.
 *
 * Builds one master with three projects, then generates the same job three
 * ways — logistics background, robotics background, and a manual C/B/A order —
 * and reads the order back from the preview and from the two exported files.
 *
 * Usage: node scripts/career/acceptance/ticket04-order.mjs --base http://127.0.0.1:30595 --db <sqlite>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { docxText } from './lib/docx-text.mjs';
import { pdfParagraphs } from './lib/pdf-text.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1] ?? fallback;
};

const BASE = (arg('base', 'http://127.0.0.1:30595')).replace(/\/$/, '');
const DB = arg('db');
const OUT = arg('out', '交付/工单01-06_第四轮返工/data/ticket04');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
}

async function call(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, text };
}

const json = (value) => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

const MASTER = `# 订单验证母稿

姓名：合成顾言
职位：产品经理
邮箱：order@example.invalid
电话：13000000000
住址：上海

## 个人简介

十年物流与制造信息化经验，做过调度、仿真和经营分析。

## 工作经历

### 2020.01-2024.12 运营负责人 · 合成供应链有限公司

- 负责区域仓配一体的日常运营与指标复盘。
- 推动调度规则优化，把平均在途时间压缩了 6%。

## 项目经历

### 2022.01-2022.12 城市配送调度平台

- 设计仓储到门店的配送算法，按车辆载重与时效约束排线。
- 上线后单均配送成本下降，调度员从手工排线改为看板复核。

### 2023.01-2023.12 高速交通组织仿真

- 基于三维仿真重现匝道拥堵场景，评估不同限流策略的效果。
- 用排队模型估算通行能力，转成可复算的参数表。

### 2021.01-2021.12 经营指标看板

- 汇总网点经营指标，做日环比与异常提示。
- 指标口径整理成文档，需求方按月核对。

## 教育背景

### 2014.09-2018.06 本科 · 物流工程 · 合成大学

## 专业技能

- 产品能力：需求分析、流程梳理、数据口径定义
- 数据能力：SQL、Excel、指标拆解
`;

const JD = `岗位职责
1. 负责调度与仿真产品的需求分析与方案设计
2. 与算法团队一起验证排线与限流策略
3. 沉淀指标口径与需求文档

任职要求
1. 三年以上物流或制造信息化经验
2. 熟悉 SQL 与数据分析
`;


async function importMaster() {
  // This script needs its own synthetic master. On a database that already has
  // one, adding the fixture would mix two people's evidence — so stop instead.
  const current = await call('/api/career/master');
  const facts = current.body?.facts ?? [];
  if (facts.length > 0) {
    const hasFixture = facts.some((fact) => String(fact.text ?? '').includes('订单履约'));
    if (!hasFixture) {
      console.log('✗ 这个库已经有母稿，且不是本脚本的合成素材；请指向一个空库（例如 data/qa/order/jade.db）');
      process.exit(2);
    }
    return;
  }
  const form = new FormData();
  form.append('file', new Blob([MASTER], { type: 'text/markdown' }), '合成订单母稿.md');
  form.append('adopt', 'true');
  const preview = await call('/api/career/master/preview', { method: 'POST', body: form });
  if (preview.status !== 200) throw new Error(`preview ${preview.status}: ${preview.text}`);
  const form2 = new FormData();
  form2.append('file', new Blob([MASTER], { type: 'text/markdown' }), '合成订单母稿.md');
  form2.append('adopt', 'true');
  const imported = await call('/api/career/master/import', { method: 'POST', body: form2 });
  if (imported.status !== 201) throw new Error(`import ${imported.status}: ${imported.text}`);
}

async function createJob(company, background) {
  const created = await call('/api/career/jobs', {
    method: 'POST',
    ...json({ company, title: '产品经理', jd: JD, link: 'https://example.invalid/jobs/1' }),
  });
  if (created.status !== 201) throw new Error(`job ${created.status}: ${created.text}`);
  const job = created.body.job ?? created.body;
  // The background is a snapshot taken at research time; the test writes it the
  // way research would, including the reading time.
  const db = new Database(DB);
  db.prepare('update career_jobs set research = ? where id = ?').run(
    JSON.stringify({
      status: 'official',
      readAt: '2026-11-27T05:00:00.000Z',
      background,
      sources: [{ url: 'https://example.invalid/about', title: '关于我们' }],
      candidates: [],
      message: '',
    }),
    job.id,
  );
  db.close();
  return job;
}

async function draftOf(jobId, pages = 0) {
  const generated = await call(`/api/career/jobs/${jobId}/drafts`, {
    method: 'POST',
    ...json({ pages, allowModel: false }),
  });
  if (generated.status !== 201) throw new Error(`draft ${generated.status}: ${generated.text}`);
  return generated.body.draft ?? generated.body;
}

async function sectionsOf(draftId) {
  const draft = await call(`/api/career/drafts/${draftId}`);
  const resumeId = draft.body.resumeId ?? draft.body.draft?.resumeId;
  const resume = await call(`/api/resume/${resumeId}`);
  return { resumeId, sections: resume.body.sections ?? [] };
}

function projectOrder(sections) {
  const section = sections.find((item) => item.type === 'projects' || item.title === '项目经历');
  return (section?.content?.items ?? []).map((item) => item.name ?? item.title ?? '');
}

async function exportedOrder(draftId) {
  const finalized = await call(`/api/career/drafts/${draftId}/final`, { method: 'POST', ...json({}) });
  if (finalized.status !== 201) throw new Error(`final ${finalized.status}: ${finalized.text}`);
  const finalId = finalized.body.final?.id ?? finalized.body.id ?? finalized.body.finalId;
  const docx = await fetch(`${BASE}/api/career/finals/${finalId}/download?format=docx`);
  const pdf = await fetch(`${BASE}/api/career/finals/${finalId}/download?format=pdf`);
  const docxBytes = Buffer.from(await docx.arrayBuffer());
  const pdfBytes = Buffer.from(await pdf.arrayBuffer());
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `order-${finalId}.docx`), docxBytes);
  writeFileSync(join(OUT, `order-${finalId}.pdf`), pdfBytes);
  const docxPlain = docxText(docxBytes);
  const pdfPlain = (await pdfParagraphs(pdfBytes)).join('\n');
  return { finalId, docxPlain, pdfPlain, content: finalized.body.final?.content ?? finalized.body.content };
}

function firstIndex(text, needle) {
  const at = text.indexOf(needle);
  return at === -1 ? Number.MAX_SAFE_INTEGER : at;
}

function assertOrder(label, text, order) {
  const positions = order.map((name) => firstIndex(text, name));
  const ok = positions.every((at, index) => at !== Number.MAX_SAFE_INTEGER && (index === 0 || positions[index - 1] <= at));
  check(`${label} 顺序 ${order.join(' > ')}`, ok, `位置 ${positions.join(',')}`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  // This script only adds its own two jobs. An earlier version deleted every
  // job, draft and final first, which wiped the delivered finals of whatever
  // database it was pointed at — passing tests must not cost someone's work.
  await importMaster();

  const logistics = await createJob('合成冷链运输有限公司', '本公司主营冷链干线运输、仓储配送与车辆调度，覆盖华东 30 个城市的门店配送。');
  const robotics = await createJob('合成机器人科技有限公司', '本公司研发搬运机器人与自动分拣产线，提供三维仿真与限流策略评估服务。');

  const logisticsDraft = await draftOf(logistics.id);
  const roboticsDraft = await draftOf(robotics.id);

  const logisticsPreview = projectOrder((await sectionsOf(logisticsDraft.id)).sections);
  const roboticsPreview = projectOrder((await sectionsOf(roboticsDraft.id)).sections);
  console.log('  物流背景项目顺序:', logisticsPreview.join(' / '));
  console.log('  机器人背景项目顺序:', roboticsPreview.join(' / '));
  check('换公司背景会改变项目顺序', logisticsPreview.join() !== roboticsPreview.join(), `${logisticsPreview[0]} vs ${roboticsPreview[0]}`);

  const logisticsFiles = await exportedOrder(logisticsDraft.id);
  const roboticsFiles = await exportedOrder(roboticsDraft.id);
  assertOrder('物流 DOCX', logisticsFiles.docxPlain, logisticsPreview);
  assertOrder('物流 PDF', logisticsFiles.pdfPlain, logisticsPreview);
  assertOrder('机器人 DOCX', roboticsFiles.docxPlain, roboticsPreview);
  assertOrder('机器人 PDF', roboticsFiles.pdfPlain, roboticsPreview);

  // Manual order: C, B, A — as a stored override, the way the editor's arrows
  // send it (the order array holds fact ids).
  const draftState = (await call(`/api/career/drafts/${logisticsDraft.id}`)).body;
  const facts = (await call('/api/career/master')).body.facts ?? [];
  const wanted = ['高速交通组织仿真', '城市配送调度平台', '经营指标看板'];
  const order = wanted
    .map((name) => facts.find((fact) => fact.text.includes(name))?.id)
    .filter(Boolean);
  check('三个项目都能按名称找到标题段', order.length === 3, `${order.length} 个`);
  const saved = await call(`/api/career/drafts/${logisticsDraft.id}`, {
    method: 'PUT',
    ...json({
      order,
      expectedUpdatedAt: draftState.updatedAt,
    }),
  });
  check('手工顺序保存为 200', saved.status === 200, `${saved.status}`);

  const manualPreview = projectOrder((await sectionsOf(logisticsDraft.id)).sections);
  check('预览按手工顺序 C/B/A', manualPreview.join('|') === wanted.join('|'), manualPreview.join(' / '));
  const manualFiles = await exportedOrder(logisticsDraft.id);
  assertOrder('手工 DOCX', manualFiles.docxPlain, wanted);
  assertOrder('手工 PDF', manualFiles.pdfPlain, wanted);

  const content = manualFiles.content ?? {};
  check('定稿冻结 JD', typeof content.jd === 'string' && content.jd.includes('调度与仿真'), `${String(content.jd ?? '').length} 字`);
  check('定稿冻结背景状态与读取时间', content.backgroundStatus === 'official' && typeof content.backgroundReadAt === 'string', `${content.backgroundStatus} / ${content.backgroundReadAt}`);
  check('定稿冻结岗位链接', typeof content.jobLink === 'string' && content.jobLink.includes('example.invalid'), String(content.jobLink ?? ''));

  // Changing the job afterwards must not rewrite a frozen final.
  const db = new Database(DB);
  db.prepare('update career_jobs set jd = ? where id = ?').run('完全不同的一份 JD。', logistics.id);
  db.close();
  const reread = await call(`/api/career/finals/${manualFiles.finalId}`);
  const frozen = reread.body.content ?? reread.body.final?.content ?? {};
  check('改岗位后旧定稿的 JD 不变', (frozen.jd ?? '') === (content.jd ?? ''), `${String(frozen.jd ?? '').slice(0, 20)}…`);

  const failed = results.filter((item) => !item.ok);
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ base: BASE, results }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
