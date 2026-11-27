#!/usr/bin/env node
/**
 * What a refused finalisation leaves behind.
 *
 * The fifth-round report found that a failure between rendering and the row
 * insert left orphan DOCX/PDF files, and that clicking 定稿 twice afterwards
 * produced V1/V2 for the same content because the fingerprint included the
 * sections' own timestamps.
 *
 * This script makes the insert fail on purpose (a SQLite trigger), checks the
 * disk and the table, removes the trigger, and then clicks 定稿 twice.
 *
 *   node scripts/career/acceptance/ticket01c-failure-injection.mjs \
 *     --base http://127.0.0.1:30630 --db data/qa/r5/db/jade.db
 */
import { createRequire } from 'node:module';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const base = arg('--base', 'http://127.0.0.1:30630');
const dbPath = arg('--db', 'data/qa/r5/db/jade.db');
if (!existsSync(dbPath)) {
  console.error(`✗ no database at ${dbPath}`);
  process.exit(2);
}
const exportsDir = join(dirname(dbPath), 'career-exports');

let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

async function call(path, init) {
  const response = await fetch(`${base}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}
const json = (path, init) =>
  call(path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });

const files = () =>
  existsSync(exportsDir)
    ? readdirSync(exportsDir)
        .map((name) => ({ name, size: statSync(join(exportsDir, name)).size }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
const rows = (db) => db.prepare('select id, version from career_finals order by version').all();

// A fresh draft, so the failed attempt is its first finalisation: reusing one
// that already has a final would short-circuit on the fingerprint and never
// reach the insert this script is about.
const job = await json('/api/career/jobs', {
  method: 'POST',
  body: JSON.stringify({
    company: '合成数据科技有限公司',
    title: '产品经理',
    jd: '岗位职责\n1. 负责数据平台的产品规划与迭代。\n任职要求\n1. 至少五年产品经验。',
    requirements: [],
    research: { status: 'skipped' },
  }),
});
const jobId = job.body?.job?.id ?? job.body?.id;
const created = await json(`/api/career/jobs/${jobId}/drafts`, {
  method: 'POST',
  body: JSON.stringify({ pages: 0, allowModel: false, allowProvisional: true }),
});
const draft = created.body?.draft ?? created.body;
if (!draft?.id) {
  console.error(`✗ could not create a draft (${created.status})`);
  process.exit(2);
}

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
const before = { rows: rows(db), files: files() };
console.log(`before: ${before.rows.length} finals, ${before.files.length} files`);

// 1. make the row insert fail
db.exec("create trigger if not exists audit_reject_final before insert on career_finals begin select raise(abort, 'isolated audit rejects final insertion'); end;");
let injected;
try {
  const first = await json(`/api/career/drafts/${draft.id}/final`, { method: 'POST', body: '{}' });
  injected = first.status;
} finally {
  db.exec('drop trigger if exists audit_reject_final;');
}
check('the refused finalisation is not reported as success', injected >= 400, `${injected}`);

const afterFailure = { rows: rows(db), files: files() };
check('no row was written', afterFailure.rows.length === before.rows.length, `${afterFailure.rows.length}`);
const newFiles = afterFailure.files.filter((file) => !before.files.some((old) => old.name === file.name));
const tempFiles = newFiles.filter((file) => file.name.endsWith('.tmp'));
check('no orphan word/pdf was left behind', newFiles.filter((f) => !f.name.endsWith('.tmp')).length === 0, newFiles.map((f) => f.name).join(', '));
check('no staged temp file was left behind', tempFiles.length === 0, tempFiles.map((f) => f.name).join(', '));

// 2. once the trigger is gone, a double click is one final, not two
const [one, two] = await Promise.all([
  json(`/api/career/drafts/${draft.id}/final`, { method: 'POST', body: '{}' }),
  json(`/api/career/drafts/${draft.id}/final`, { method: 'POST', body: '{}' }),
]);
check('both clicks succeed', one.status < 300 && two.status < 300, `${one.status}/${two.status}`);
check('both clicks return the same final', one.body?.id === two.body?.id, `${one.body?.id} vs ${two.body?.id}`);
const afterRetry = rows(db);
check('only one new version exists', afterRetry.length === before.rows.length + 1, `${afterRetry.length}`);
const made = one.body?.id;
const pair = files().filter((file) => file.name.startsWith(made));
check('exactly the two files of that final exist', pair.length === 2, pair.map((f) => f.name).join(', '));
check(
  'the earlier finals keep their files',
  before.files.every((old) => files().some((now) => now.name === old.name && now.size === old.size)),
);

db.close();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
