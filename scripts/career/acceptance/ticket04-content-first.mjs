#!/usr/bin/env node
/**
 * Ticket 04 — content-first selection, manual order, and the frozen job snapshot.
 *
 * Replays the reviewer's sample: eighteen distinct data-platform paragraphs plus one
 * irrelevant paragraph, in a master that is imported fresh through the HTTP API. It then
 * proves three things software alone can decide:
 *
 *   1. "不限篇幅" keeps every supported paragraph and never picks the irrelevant one, while
 *      asking for one page still trims (so the old behaviour is intact).
 *   2. A manual reorder reaches the preview and both downloaded files in the same order.
 *   3. The final keeps the JD it was written against: editing the job afterwards does not
 *      rewrite an old final.
 *
 * Usage: node scripts/career/acceptance/ticket04-content-first.mjs --base http://127.0.0.1:3100
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docxText } from './lib/docx-text.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const BASE = value('base', 'http://127.0.0.1:3100').replace(/\/$/, '');
const dbPath = value('db', '');

const SQL_PARAGRAPHS = [
  '用窗口函数重写月活统计，把原来三层嵌套子查询压成一次扫描，查询耗时从 42 秒降到 6 秒。',
  '为订单事实表补建日期维度与门店维度，统一了九个业务口径下的同比与环比算法。',
  '把每日全量重算改成分区增量，重跑成本从八小时降到四十分钟，夜间窗口不再挤占报表时间。',
  '排查慢查询时发现联合索引顺序错误，调整后分页接口的响应时间稳定在 120 毫秒以内。',
  '写了一套数据质量校验规则，覆盖空值率、主键唯一与金额守恒三类问题，每天凌晨自动巡检。',
  '把散落在脚本里的取数逻辑收敛成参数化模板，业务方自助取数比例从三成升到七成。',
  '为促销活动搭建实时看板，用流式聚合替代小时级批处理，活动期间指标延迟控制在两分钟。',
  '梳理会员等级变更的缓慢变化维，用拉链表保留历史归属，回溯类问题不再依赖备份库。',
  '和财务对齐收入确认口径，补齐退款与跨期分摊的关联字段，月结差异从十几笔降到两笔。',
  '把调度任务按依赖拆成四层，关键路径加告警，任务失败的平均发现时间从半天缩短到十分钟。',
  '为仓配场景建立库龄与周转指标，按库区与品类下钻，帮助运营找到压货最久的三类商品。',
  '用散列分桶解决大表关联倾斜，最慢的关联步骤从七十分钟降到九分钟。',
  '把报表结果沉淀成宽表并加缓存，早高峰并发查询不再排队，失败率从百分之二降到零。',
  '为主数据建立一致性校验，供应商编码与合同编号的重复率从百分之五降到千分之三。',
  '编写 SQL 规范与评审清单，新人提交的查询常见问题在评审阶段就能拦下。',
  '重构历史宽表的加工链路，合并重复计算步骤，集群资源占用下降三成。',
  '为客服工单建立分类汇总视图，按渠道与问题类型统计，支撑每周例会的问题归因。',
  '把异常订单的识别规则写成可配置的 SQL 片段，运营可以自己调整阈值而不改代码。',
];
const NOISE = '负责办公室绿植养护与快递代收，每周整理一次公共区域。';

const JD = `岗位职责
1. 负责数据仓库的分层建模与指标口径统一。
2. 负责离线与实时任务的调度与数据质量监控。
3. 支持业务方的取数需求并沉淀查询模板。
任职要求
1. 熟练使用 SQL 完成复杂查询与性能优化。
2. 熟悉数仓分层、维度建模与指标治理。
3. 了解调度系统与数据质量规则。`;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const call = async (path, init = {}) => {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, text, headers: response.headers };
};

const masterMarkdown = () => {
  const lines = ['# 合成数据平台母稿', '', '姓名：合成祁安', '邮箱：qi.an@example.invalid', '电话：13900000004', '住址：广东深圳', '求职意向：数据平台产品经理', '', '## 工作经历', '', '### 数据平台工程师｜合成数据科技有限公司', '', '2020.03-2024.06', ''];
  for (const paragraph of SQL_PARAGRAPHS) lines.push(`- ${paragraph}`);
  lines.push(`- ${NOISE}`);
  lines.push('', '## 教育背景', '', '### 合成大学｜本科｜计算机科学与技术', '', '2016.09-2020.06');
  return lines.join('\n');
};

const importMaster = async () => {
  const form = new FormData();
  form.append('file', new Blob([masterMarkdown()], { type: 'text/markdown' }), 'ticket04-master.md');
  form.append('adopt', 'true');
  const preview = await call('/api/career/master/preview', { method: 'POST', body: form });
  check('预览合成母稿', preview.status === 200, `HTTP ${preview.status} ${typeof preview.body === 'object' ? preview.body.count ?? '' : ''}`);
  const again = new FormData();
  again.append('file', new Blob([masterMarkdown()], { type: 'text/markdown' }), 'ticket04-master.md');
  again.append('adopt', 'true');
  const imported = await call('/api/career/master/import', { method: 'POST', body: again });
  check('导入合成母稿', imported.status === 201 || imported.status === 200, `HTTP ${imported.status} ${JSON.stringify(imported.body).slice(0, 120)}`);
};

const createJob = async (jd) => {
  const created = await call('/api/career/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ company: '合成数据科技有限公司', title: '数据平台产品经理', jd, link: '' }),
  });
  if (created.status !== 201 && created.status !== 200) throw new Error(`create job failed ${created.status} ${created.text.slice(0, 200)}`);
  return created.body.job?.id ?? created.body.id;
};

const generate = (jobId, pages) =>
  call(`/api/career/jobs/${jobId}/drafts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pages, allowModel: false, allowProvisional: true }),
  });

const download = async (finalId, format) => {
  const response = await fetch(`${BASE}/api/career/finals/${finalId}/download?format=${format}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
};

const pdfText = async (bytes) => {
  const { Document } = await import('mupdf');
  const document = Document.openDocument(bytes, 'application/pdf');
  let text = '';
  for (let page = 0; page < document.countPages(); page += 1) {
    text += `${document.loadPage(page).toStructuredText('preserve-whitespace').asText()}\n`;
  }
  return text;
};

const work = mkdtempSync(join(tmpdir(), 'ticket04-'));

const run = async () => {
  await importMaster();
  const jobId = await createJob(JD);

  const contentFirst = await generate(jobId, 0);
  check('不限篇幅生成稿件', contentFirst.status === 201, `HTTP ${contentFirst.status}`);
  const draft = contentFirst.body.draft ?? contentFirst.body;
  const picks = draft.picks ?? [];
  const sqlPicks = picks.filter((pick) => SQL_PARAGRAPHS.includes(pick.text ?? pick.original));
  check('不限篇幅保住全部 18 条', sqlPicks.length === 18, `实际 ${sqlPicks.length} 条`);
  check('无关材料不入选', picks.every((pick) => !(pick.text ?? '').includes('绿植养护')), NOISE);
  check('稿件页数记录为不限（0）', Number(draft.pages) === 0, `pages=${draft.pages}`);

  const onePage = await generate(jobId, 1);
  const onePageDraft = onePage.body.draft ?? onePage.body;
  const onePageSql = (onePageDraft.picks ?? []).filter((pick) => SQL_PARAGRAPHS.includes(pick.text ?? pick.original));
  check('显式一页仍会裁段（旧行为不变）', onePageSql.length < 18, `一页 ${onePageSql.length} 条 / 不限 18 条`);

  // Manual order: ask for the paragraphs in reverse, as the draft editor's 上移/下移 does.
  // Only the experience bullets are reordered; the header fields are printed by the template,
  // not in paragraph order, so they would not be an honest test of ordering.
  const order = picks
    .filter((pick) => SQL_PARAGRAPHS.includes(pick.original))
    .map((pick) => pick.factId)
    .reverse();
  const revised = await call(`/api/career/drafts/${draft.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ order, expectedUpdatedAt: draft.updatedAt }),
  });
  check('提交人工顺序', revised.status === 200 || revised.status === 201, `HTTP ${revised.status}`);
  const afterOrder = (revised.body.draft ?? revised.body).picks ?? [];
  const firstThree = afterOrder.slice(0, 3).map((pick) => pick.factId);
  check('预览顺序跟随人工顺序', JSON.stringify(firstThree) === JSON.stringify(order.slice(0, 3)), firstThree.join(','));

  const finalised = await call(`/api/career/drafts/${draft.id}/final`, { method: 'POST' });
  check('定稿成功', finalised.status === 201 || finalised.status === 200, `HTTP ${finalised.status}`);
  const final = finalised.body.final ?? finalised.body;
  const content = final.content ?? {};
  check('定稿冻结了 JD', String(content.jd ?? '').includes('数据仓库的分层建模'), String(content.jd ?? '').slice(0, 24));
  check('定稿记录了公司背景状态', typeof content.backgroundStatus === 'string', content.backgroundStatus ?? '');

  const docx = await download(final.id, 'docx');
  const pdf = await download(final.id, 'pdf');
  check('下载 DOCX', docx.status === 200 && docx.bytes.length > 1000, `${docx.bytes.length} bytes sha256 ${docx.sha256.slice(0, 12)}`);
  check('下载 PDF', pdf.status === 200 && pdf.bytes.length > 1000, `${pdf.bytes.length} bytes`);
  writeFileSync(join(work, 'order.docx'), docx.bytes);

  const docxBody = docxText(docx.bytes);
  const pdfBody = await pdfText(pdf.bytes);
  const squash = (value) => value.replace(/\s/g, '');
  const positions = (text) => order.map((id) => {
    const pick = afterOrder.find((item) => item.factId === id);
    const sentence = squash(pick?.text ?? '').slice(0, 10);
    return { sentence, at: squash(text).indexOf(sentence) };
  });
  const docxPositions = positions(docxBody);
  const pdfPositions = positions(pdfBody);
  const monotonic = (list) => list.every((item, index) => index === 0 || (item.at >= 0 && list[index - 1].at >= 0 && item.at > list[index - 1].at));
  check('DOCX 正文顺序等于人工顺序', monotonic(docxPositions), docxPositions.slice(0, 3).map((item) => `${item.at}`).join(','));
  check('PDF 正文顺序等于人工顺序', monotonic(pdfPositions), pdfPositions.slice(0, 3).map((item) => `${item.at}`).join(','));

  // The final must not follow later edits of the job. There is no job-update endpoint, so the
  // edit is made straight in the database, which is exactly what a later edit would do.
  if (dbPath) {
    const { default: Database } = await import('better-sqlite3');
    const handle = new Database(dbPath, { readonly: false });
    handle.prepare('UPDATE career_jobs SET jd = ? WHERE id = ?').run(`${JD}\n\n补充：这条要求是定稿之后才加的。`, jobId);
    handle.close();
    check('在库里修改岗位 JD', true, jobId);
  } else {
    check('在库里修改岗位 JD', false, '需要 --db 指向本次运行的库');
  }
  const reloaded = await call(`/api/career/finals/${final.id}`);
  const reloadedContent = (reloaded.body.final ?? reloaded.body).content ?? {};
  check('旧定稿不跟随后来的 JD 修改', !String(reloadedContent.jd ?? '').includes('定稿之后才加'), String(reloadedContent.jd ?? '').slice(0, 24));

  const passed = results.filter((item) => item.ok).length;
  console.log(`\n${passed}/${results.length} 通过`);
  writeFileSync(join(work, 'report.json'), JSON.stringify({ base: BASE, results, work }, null, 2));
  console.log(`工作目录：${work}`);
  if (passed !== results.length) process.exitCode = 1;
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
