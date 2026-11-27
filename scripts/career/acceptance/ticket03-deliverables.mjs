#!/usr/bin/env node
/**
 * Ticket 03, last step: the six files go out of the restored master, not out of
 * the machine that happened to have the drafts.
 *
 *   node scripts/career/acceptance/ticket03-deliverables.mjs \
 *       --base http://127.0.0.1:30592 --source-db data/qa/t03.db \
 *       --out "交付/工单01-06/02_母稿与投递件"
 *
 * Jobs are re-created from their stored JD text, so the drafts are genuinely
 * made on the restored machine. Only synthetic case D's JD is read from a file.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:30592' },
    'source-db': { type: 'string', default: 'data/qa/t03.db' },
    out: { type: 'string', default: '交付/工单01-06/02_母稿与投递件' },
  },
});
const BASE = values.base.replace(/\/$/, '');
const OUT = values.out;

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
};
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const call = async (path, init) => {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
};
const post = (path, payload) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
const download = async (url, to) => {
  const response = await fetch(`${BASE}${url}`);
  if (response.status !== 200) return { status: response.status };
  const buffer = Buffer.from(await response.arrayBuffer());
  mkdirSync(join(to, '..'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(to, buffer);
  return { status: 200, bytes: buffer.byteLength };
};

async function main() {
  const jobs = [
    { key: 'A', company: 'Udesk（北京沃丰时代数据科技有限公司）', title: '产品经理', jd: null },
    { key: 'B', company: '新时达（海尔智家·具身智能创业团队）', title: '产品经理', jd: null },
    { key: 'C', company: '星辰智械（示例·具身智能机器人公司）', title: '产品经理（机器人产品线）', jd: null },
  ];
  const source = new Database(values['source-db'], { readonly: true });
  for (const job of jobs) {
    const row = source.prepare('SELECT company, title, jd, link, requirements, research FROM career_jobs WHERE company = ? AND title = ?').get(job.company, job.title);
    check(Boolean(row), `源库里找到 ${job.key} 岗位`, job.company);
    if (row) {
      job.jd = row.jd;
      job.link = row.link ?? '';
      job.requirements = row.requirements ?? null;
      job.research = row.research ?? null;
    }
  }
  source.close();

  mkdirSync(OUT, { recursive: true });
  const manifest = [];
  for (const job of jobs) {
    const created = await post('/api/career/jobs', {
      company: job.company,
      title: job.title,
      jd: job.jd,
      link: job.link,
      requirements: job.requirements,
      research: job.research,
    });
    check(created.status === 201 || created.status === 200, `${job.key} 岗位建在恢复库上`, `${created.status} ${JSON.stringify(created.body).slice(0, 160)}`);
    const jobId = created.body?.id ?? created.body?.job?.id;
    if (!jobId) continue;

    const draftRes = await post(`/api/career/jobs/${jobId}/drafts`, { pages: 0, allowModel: false, allowProvisional: true });
    check(draftRes.status === 201, `${job.key} 生成稿件`, `${draftRes.status} ${JSON.stringify(draftRes.body?.error ?? '').slice(0, 160)}`);
    const draft = draftRes.body?.draft;
    if (!draft) continue;
    check(Number(draft.pages) === 0, `${job.key} 用内容优先档（pages=0）`, String(draft.pages));

    const finalRes = await post(`/api/career/drafts/${draft.id}/final`, {});
    check(finalRes.status === 201 || finalRes.status === 200, `${job.key} 定稿`, `${finalRes.status} ${JSON.stringify(finalRes.body).slice(0, 160)}`);
    const finalId = finalRes.body?.id ?? finalRes.body?.final?.id;
    if (!finalId) continue;

    const name = { A: 'A_Udesk_产品经理', B: 'B_新时达具身智能_产品经理', C: 'C_星辰智械_产品经理（机器人产品线）' }[job.key];
    const files = [];
    for (const format of ['docx', 'pdf']) {
      const target = join(OUT, `${name}.${format}`);
      const got = await download(`/api/career/finals/${finalId}/download?format=${format}`, target);
      check(got.status === 200 && existsSync(target), `${job.key} 下载 ${format}`, JSON.stringify(got));
      if (got.status === 200) {
        files.push({ format, file: target, bytes: statSync(target).size, sha256: sha256(target) });
      }
    }
    manifest.push({
      key: job.key,
      company: job.company,
      title: job.title,
      jobId,
      draftId: draft.id,
      picks: draft.picks?.length ?? null,
      pageCount: draft.pageCount,
      finalId,
      fingerprint: finalRes.body?.content?.fingerprint ?? finalRes.body?.fingerprint ?? finalRes.body?.final?.fingerprint ?? null,
      files,
    });
  }

  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(OUT, '清单.json'), JSON.stringify({ generatedAt: new Date().toISOString(), base: BASE, master: (await call('/api/career/master')).body?.revision, deliverables: manifest }, null, 2), 'utf8');
  console.log(`\n清单：${join(OUT, '清单.json')}`);
}

await main();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
