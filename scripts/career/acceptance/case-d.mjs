// Acceptance case D: a job that is neither of the two real ones.
//
// The user left the third job to me to pick and annotate. It is a self-written
// example JD (docs/career/fixtures/C_案例D_示例岗位_机器人产品经理.md) about a
// robot product line, so it also covers the path where the company's own site
// cannot be found: the draft still has to come out, one page, with picks that
// follow *this* JD rather than A/B.
//   node data/m1/case-d.mjs http://127.0.0.1:30570
import { readFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://127.0.0.1:30570';
const FILE = 'C:/Users/14011/Desktop/岗位简历工作台/docs/career/fixtures/C_案例D_示例岗位_机器人产品经理.md';
const COMPANY = '星辰智械（示例·具身智能机器人公司）';
const TITLE = '产品经理（机器人产品线）';

const call = async (method, path, body) => {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
};

const text = readFileSync(FILE, 'utf8');
const body = text.slice(text.indexOf('# 岗位原文') + '# 岗位原文'.length);
const jd = body.slice(0, body.search(/\r?\n# /) < 0 ? undefined : body.search(/\r?\n# /)).trim();

const existing = (await call('GET', '/api/career/jobs')).find((job) => job.company === COMPANY);
const job = existing ?? (await call('POST', '/api/career/jobs', { company: COMPANY, title: TITLE, jd }));
console.log(`job ${job.id} ${job.company} / ${job.title}: ${job.requirements.length} requirements`);
for (const requirement of job.requirements) console.log(`   [${requirement.kind}] ${requirement.text}`);

// No official site exists for an example company: research is allowed to end in
// any non-official state, the draft must not depend on it.
const research = await call('POST', `/api/career/jobs/${job.id}/research`, {});
console.log(`research ${research.status}; background ${research.background.length} chars; sources ${research.sources.length}`);

const { draft, note } = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: false, allowProvisional: true });
console.log(`draft ${draft.id} v${draft.version} pages=${draft.pageCount} provisional=${draft.provisional} picks=${draft.picks.length}`);
console.log(`note: ${note}`);
const headers = new Map(draft.facts.filter((fact) => fact.kind === 'header').map((fact) => [fact.group, fact.text]));
for (const pick of draft.picks) {
  const fact = draft.facts.find((item) => item.id === pick.factId);
  const mark = [fact.section, fact.provisional ? '暂用' : '', fact.kind].filter(Boolean).join('|');
  const group = fact.kind === 'bullet' ? headers.get(fact.group)?.slice(0, 24) : '';
  console.log(`  [${mark}] ${group ? `{${group}} ` : ''}${pick.text}`);
}
