#!/usr/bin/env node
/**
 * Marks the 游隼智能 stint as an internship and proves it reaches the page.
 *
 * The review found the internship printed as a full-time job. Its heading says
 * nothing ("AI 提示词工程师｜游隼智能（深圳）有限公司｜2023.09-2023.12"), so the
 * honest fix is the one the plan asks for: identity comes from structured data
 * or the user, never from guessing at duties. This script sets `entry.internship`
 * on that heading, generates a draft, and checks the rendered sections.
 *
 * Usage: node scripts/career/acceptance/fix-internship.mjs --base http://127.0.0.1:3100 --job <jobId> --match 游隼智能
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, item, index, all) => {
    if (item.startsWith('--')) pairs.push([item.slice(2), all[index + 1] ?? 'true']);
    return pairs;
  }, []),
);
const base = (args.base ?? 'http://127.0.0.1:3100').replace(/\/$/, '');
const match = args.match ?? '游隼智能';
const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
};
const call = async (path, init) => {
  const response = await fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};

const master = await call('/api/career/master');
check('母稿可读', master.status === 200, `HTTP ${master.status}`);
if (master.status !== 200) process.exit(2);

const facts = master.body.facts;
const headings = facts.filter((fact) => fact.kind === 'header' && fact.text.includes(match));
check('找到那家公司的经历标题', headings.length >= 1, `${headings.length} 条：${headings[0]?.text ?? '—'}`);
if (headings.length === 0) process.exit(2);

// The same heading can come from several files (one per source); mark every copy.
const ids = new Set(headings.map((fact) => fact.id));
const patched = facts.map((fact) =>
  ids.has(fact.id) ? { ...fact, entry: { ...(fact.entry ?? { org: '', title: '', start: '', end: '', current: false }), internship: true } } : fact,
);
const saved = await call('/api/career/master', {
  method: 'PUT',
  body: JSON.stringify({ baseRevision: master.body.revision, facts: patched, note: `把「${match}」标为实习（结构化身份，不靠职责文字猜）` }),
});
check('写入实习身份', saved.status === 200, `HTTP ${saved.status} rev ${saved.body?.revision ?? '?'}`);
if (saved.status !== 200) process.exit(2);

const job = args.job;
if (!job) {
  console.log('\n（未给 --job，跳过稿件渲染检查）');
  process.exit(results.some((item) => !item.ok) ? 1 : 0);
}

const draft = await call(`/api/career/jobs/${job}/drafts`, {
  method: 'POST',
  body: JSON.stringify({ pages: 1, allowModel: false, allowProvisional: true }),
});
check('生成岗位稿', draft.status === 201, `HTTP ${draft.status} pages=${draft.body?.pageCount ?? '?'} picks=${draft.body?.draft?.picks?.length ?? '?'}`);
if (draft.status !== 201) process.exit(2);

const resumeId = draft.body.draft.resumeId;
const resume = await call(`/api/resume/${resumeId}`);
check('渲染出的稿件可读', resume.status === 200, `HTTP ${resume.status}`);
const sections = resume.body?.sections ?? [];
const intern = sections.find((section) => section.title === '实习经历');
const work = sections.find((section) => section.title === '工作经历');
check('有独立的「实习经历」', Boolean(intern), `items=${intern?.content?.items?.length ?? 0}`);
const internItem = intern?.content?.items?.[0] ?? {};
check('实习职位带「（实习）」标注', String(internItem.position ?? '').includes('实习'), String(internItem.position ?? '—'));
check('同一段没有同时出现在「工作经历」', !(work?.content?.items ?? []).some((item) => String(item.company ?? '').includes(match)));
const fullTime = (work?.content?.items ?? []).map((item) => String(item.company ?? ''));
check('其他正式岗位仍在「工作经历」', fullTime.length > 0, fullTime.slice(0, 3).join(' / '));

const failed = results.filter((item) => !item.ok).length;
console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${results.length - failed}/${results.length}`);
process.exit(failed === 0 ? 0 : 1);
