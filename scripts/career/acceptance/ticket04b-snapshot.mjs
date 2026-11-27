#!/usr/bin/env node
/**
 * A draft keeps the evidence it was generated from.
 *
 * The fifth round asked for this: generate while the company's background is
 * unknown, look it up afterwards, and finalising the old draft must still say
 * "no background was used". A fresh draft picks the newer evidence up.
 *
 *   node scripts/career/acceptance/ticket04b-snapshot.mjs \
 *     --base http://127.0.0.1:30631 --db data/qa/r5/master/jade.db
 *
 * Exit 0 = every assertion held, 1 = one failed, 2 = could not run.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const BASE = (arg('--base', 'http://127.0.0.1:30631')).replace(/\/$/, '');
const DB = arg('--db', 'data/qa/r5/master/jade.db');

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
};

async function call(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

const JD = [
  '岗位职责',
  '1. 负责物流调度系统的产品设计。',
  '任职要求',
  '1. 至少五年供应链相关经验。',
].join('\n');

const job = await call('/api/career/jobs', {
  method: 'POST',
  body: JSON.stringify({ company: '快照验证科技有限公司', title: '产品经理', jd: JD, link: 'https://example.invalid/job/1' }),
});
if (job.status !== 201) {
  console.error(`✗ could not create a job — ${job.status} ${JSON.stringify(job.body)}`);
  process.exit(2);
}
const jobId = job.body.job?.id ?? job.body.id;

const first = await call(`/api/career/jobs/${jobId}/drafts`, {
  method: 'POST',
  body: JSON.stringify({ pages: 0, allowModel: false, allowProvisional: true }),
});
check(first.status === 201, '第一次生成成功', `HTTP ${first.status}`);
const draftA = first.body.draft;
check(draftA?.snapshot?.backgroundStatus === 'skipped', '生成时没有背景 → 快照记 skipped', String(draftA?.snapshot?.backgroundStatus));
check((draftA?.snapshot?.background ?? '') === '', '快照里的背景摘要为空');
check(draftA?.snapshot?.jobLink === 'https://example.invalid/job/1', '快照记下了招聘页链接', String(draftA?.snapshot?.jobLink));

// Now the background arrives — after the draft existed.
const db = new (require('better-sqlite3'))(DB);
db.prepare('update career_jobs set research = ? where id = ?').run(
  JSON.stringify({
    status: 'official',
    background: '本公司主营快递物流、仓储配送与干线运输。',
    sources: ['https://example.invalid/about'],
    readAt: new Date().toISOString(),
  }),
  jobId,
);
db.close();

const finalA = await call(`/api/career/drafts/${draftA.id}/final`, { method: 'POST', body: '{}' });
check(finalA.status === 201, '旧草稿仍可定稿', `HTTP ${finalA.status}`);
const contentA = finalA.body.content ?? {};
check(contentA.backgroundStatus === 'skipped', '旧定稿仍写着「生成时没有背景」', String(contentA.backgroundStatus));
check((contentA.background ?? '') === '', '旧定稿里没有后补的背景');
check(contentA.jd === JD, '旧定稿的 JD 是生成当时那份');
check(contentA.jobLink === 'https://example.invalid/job/1', '旧定稿记着当时的招聘页链接');

const second = await call(`/api/career/jobs/${jobId}/drafts`, {
  method: 'POST',
  body: JSON.stringify({ pages: 0, allowModel: false, allowProvisional: true }),
});
const draftB = second.body.draft;
check(second.status === 201, '背景到位后可以再生成一版', `HTTP ${second.status}`);
check(draftB?.snapshot?.backgroundStatus === 'official', '新草稿的快照记为 official', String(draftB?.snapshot?.backgroundStatus));
check((draftB?.snapshot?.background ?? '').includes('仓储配送'), '新草稿快照带上了背景摘要');

const finalB = await call(`/api/career/drafts/${draftB.id}/final`, { method: 'POST', body: '{}' });
check(finalB.status === 201, '新草稿定稿成功', `HTTP ${finalB.status}`);
const contentB = finalB.body.content ?? {};
check(contentB.backgroundStatus === 'official', '新定稿记下了背景状态');
check((contentB.background ?? '').includes('仓储配送'), '新定稿带上了当时的背景摘要');
check(Boolean(contentB.backgroundReadAt), '新定稿记下了背景读取时间', String(contentB.backgroundReadAt));

const finalId = finalA.body.id;
const old = await call(`/api/career/finals/${finalId}`);
check(old.status === 200, '旧定稿还能重新读到', `HTTP ${old.status}`);
check((old.body.final?.content ?? old.body.content)?.backgroundStatus === 'skipped', '重新读取旧定稿仍是 skipped');
check(((old.body.final?.content ?? old.body.content)?.background ?? '') === '', '重新读取旧定稿仍没有背景');

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
