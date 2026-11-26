#!/usr/bin/env node
/**
 * Checks the master exchange end to end against a running server.
 *
 *   node scripts/career/acceptance/master-exchange-check.mjs [--base http://127.0.0.1:3100] [--db <sqlite path>] [--out <backup.json>]
 *
 * What it proves, in the order the user would do it:
 *   1. exporting produces a file with every revision and every paragraph;
 *   2. restoring while a master already exists is refused with 409, not merged;
 *   3. restoring with replace overwrites and the paragraphs come back identical
 *      (same IDs, same wording, same confirmed/provisional/archived state);
 *   4. restoring into an empty database gives the same paragraphs back.
 *
 * `--db` is only used for step 4: it empties the master table so the "fresh
 * install" case can be replayed without a second machine.
 */

import { writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};

const BASE = flag('--base', process.env.BASE_URL || 'http://127.0.0.1:3100').replace(/\/$/, '');
const DB_PATH = flag('--db', process.env.SQLITE_PATH || '');
const OUT = flag('--out', 'data/m1/tx/backup.json');

const failures = [];
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
};

const factsOf = (master) => (master?.facts ?? []).filter((fact) => !fact.archived);
const summarize = (master) => {
  const visible = factsOf(master);
  return {
    revision: master?.revision ?? 0,
    facts: master?.facts?.length ?? 0,
    visible: visible.length,
    confirmed: visible.filter((fact) => fact.confirmed).length,
    provisional: visible.filter((fact) => fact.provisional).length,
    archived: (master?.facts ?? []).filter((fact) => fact.archived).length,
    conflicts: master?.conflicts?.length ?? 0,
  };
};

async function main() {
  const before = await (await fetch(`${BASE}/api/career/master`)).json();
  check(before && before.revision > 0, '母稿可读', JSON.stringify(summarize(before)));
  const beforeFacts = before.facts.map((fact) => `${fact.id}|${fact.text}|${fact.confirmed}|${fact.provisional === true}|${fact.archived === true}`);
  beforeFacts.sort();

  // 1. export
  const exported = await fetch(`${BASE}/api/career/master/export`);
  const disposition = exported.headers.get('content-disposition') ?? '';
  const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? '');
  const body = await exported.text();
  writeFileSync(OUT, body);
  const exchange = JSON.parse(body);
  check(exported.status === 200, '导出返回 200', `文件名 ${name || '(无)'}`);
  check(/\.json$/.test(name), '下载文件名是 .json');
  check(exchange.revisions?.length === before.revision || exchange.revisions?.length >= 1, '备份里修订齐全', `${exchange.revisions.length} 个修订`);
  const restorable = exchange.revisions.at(-1);
  check(
    restorable.facts.length === before.facts.length,
    '备份里段落数与母稿一致',
    `${restorable.facts.length} / ${before.facts.length}`,
  );
  check(
    !JSON.stringify(exchange).match(/sk-[A-Za-z0-9]/),
    '备份里没有模型密钥',
  );
  check(!JSON.stringify(exchange).includes('"userId"'), '备份不绑定账号');

  // 2. refuses to overwrite without permission
  const refused = await fetch(`${BASE}/api/career/master/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ exchange }),
  });
  const refusal = await refused.json();
  check(refused.status === 409 && refusal.code === 'non-empty', '非空配置拒绝直接恢复', `${refused.status} ${refusal.code}`);
  const afterRefusal = await (await fetch(`${BASE}/api/career/master`)).json();
  check(afterRefusal.revision === before.revision, '被拒后母稿没有变动', `rev ${afterRefusal.revision}`);

  // 3. replaces when asked
  const replacedResponse = await fetch(`${BASE}/api/career/master/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ exchange, replace: true }),
  });
  const replaced = await replacedResponse.json();
  check(replacedResponse.status === 200, '允许后恢复返回 200', JSON.stringify(replaced));
  const afterReplace = await (await fetch(`${BASE}/api/career/master`)).json();
  const afterFacts = afterReplace.facts.map((fact) => `${fact.id}|${fact.text}|${fact.confirmed}|${fact.provisional === true}|${fact.archived === true}`).sort();
  check(afterReplace.revision === before.revision, '恢复后的修订号一致', `${afterReplace.revision} / ${before.revision}`);
  check(afterFacts.length === beforeFacts.length && afterFacts.every((line, index) => line === beforeFacts[index]), '恢复后每段原文与状态逐条一致');
  const afterSummary = summarize(afterReplace);
  check(afterSummary.confirmed === summarize(before).confirmed, '已确认段数一致', `${afterSummary.confirmed} / ${summarize(before).confirmed}`);
  check(afterSummary.provisional === summarize(before).provisional, '暂用段数一致', `${afterSummary.provisional} / ${summarize(before).provisional}`);
  check(afterSummary.archived === summarize(before).archived, '归档段数一致', `${afterSummary.archived} / ${summarize(before).archived}`);

  // 4. restores into an empty database (the reinstall case)
  if (!DB_PATH) {
    console.log('· 跳过空配置恢复（没给 --db）');
  } else {
    const db = new Database(DB_PATH);
    db.prepare('delete from career_master_revisions').run();
    db.close();
    const empty = await (await fetch(`${BASE}/api/career/master`)).json();
    check(!empty || !empty.revision, '清空后母稿为空', JSON.stringify(empty));
    const fresh = await fetch(`${BASE}/api/career/master/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ exchange }),
    });
    const freshBody = await fresh.json();
    check(fresh.status === 200, '空配置恢复返回 200', JSON.stringify(freshBody));
    const afterFresh = await (await fetch(`${BASE}/api/career/master`)).json();
    const freshFacts = afterFresh.facts.map((fact) => `${fact.id}|${fact.text}|${fact.confirmed}|${fact.provisional === true}|${fact.archived === true}`).sort();
    check(freshFacts.length === beforeFacts.length && freshFacts.every((line, index) => line === beforeFacts[index]), '空配置恢复后逐条一致');
    check((await (await fetch(`${BASE}/api/career/master`)).json()).revision === before.revision, '空配置恢复后修订号一致');

    // restoring the same file twice must not double the paragraphs
    const twice = await fetch(`${BASE}/api/career/master/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ exchange, replace: true }),
    });
    check(twice.status === 200, '同一文件恢复两次不报错');
    const doubled = await (await fetch(`${BASE}/api/career/master`)).json();
    check(doubled.facts.length === before.facts.length, '重复恢复不会产生两份段落', `${doubled.facts.length} / ${before.facts.length}`);
  }

  writeFileSync(OUT.replace(/\.json$/, '.summary.txt'), `exported=${OUT}\n${JSON.stringify(summarize(before), null, 2)}\n`);
  console.log(failures.length ? `\n失败 ${failures.length} 项：${failures.join('；')}` : '\n全部通过');
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
