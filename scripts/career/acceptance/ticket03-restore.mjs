#!/usr/bin/env node
/**
 * Ticket 03, second half: put the exported revision back into an empty machine
 * and prove it is the same one.
 *
 *   node scripts/career/acceptance/ticket03-restore.mjs \
 *       --source-base http://127.0.0.1:30591 --target-base http://127.0.0.1:30592 \
 *       --exchange data/qa/t03-master.json
 *
 * Run it twice with the same exchange file: the second run proves that
 * restoring is a replacement, not an append.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    'source-base': { type: 'string', default: 'http://127.0.0.1:30591' },
    'target-base': { type: 'string', default: 'http://127.0.0.1:30592' },
    exchange: { type: 'string', default: 'data/qa/t03-master.json' },
    phase: { type: 'string', default: 'restore' },
  },
});
const TARGET = values['target-base'].replace(/\/$/, '');

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
};
const call = async (base, path, init) => {
  const response = await fetch(`${base}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
};
const post = (base, path, payload) =>
  call(base, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

const signature = (facts) =>
  facts
    .map((fact) => [fact.id, fact.section, fact.group, fact.kind, fact.text, fact.confirmed ? 1 : 0, fact.archived ? 1 : 0].join('\u0001'))
    .sort()
    .join('\n');

async function main() {
  const exchange = JSON.parse(readFileSync(values.exchange, 'utf8'));
  const expected = exchange.revisions[exchange.revisions.length - 1];
  console.log(`交换文件：${exchange.revisions.length} 版，最后一版 rev ${expected.revision}，${expected.facts.length} 段`);

  if (values.phase === 'restore') {
    const target = await call(TARGET, '/api/career/master');
    const empty = !target.body || !Array.isArray(target.body.facts) || target.body.facts.length === 0;
    check(empty, '目标机器上还没有母简历', JSON.stringify(target.body).slice(0, 120));

    const first = await post(TARGET, '/api/career/master/restore', { exchange: exchange });
    check(first.status === 200, '空库恢复', `${first.status} ${JSON.stringify(first.body).slice(0, 200)}`);

    const restored = (await call(TARGET, '/api/career/master')).body;
    check(Number(restored.revision) === Number(expected.revision), `恢复后修订号一致（${restored.revision}）`);
    check(signature(restored.facts) === signature(expected.facts), '恢复后每一段都一致（id／小节／分组／正文／状态）',
      `${restored.facts.length} vs ${expected.facts.length}`);

    // The exchange file is the source of truth here: the exporting machine may
    // already be gone by the time this runs.
    check(signature(expected.facts) === signature(restored.facts), '恢复出来的每一段都等于导出文件里的那一版');

    const again = await post(TARGET, '/api/career/master/restore', { exchange: exchange, replace: true });
    check(again.status === 200, '同一文件再恢复一次', String(again.status));
    const twice = (await call(TARGET, '/api/career/master')).body;
    check(twice.facts.length === restored.facts.length, '重复恢复不会变成两份', `${twice.facts.length} 段`);
  }

  if (values.phase === 'after-restart') {
    const restored = (await call(TARGET, '/api/career/master')).body;
    check(Number(restored.revision) === Number(expected.revision), `重启后仍是 rev ${expected.revision}`);
    check(signature(restored.facts) === signature(expected.facts), '重启后每一段仍然一致');
    const exported = await call(TARGET, '/api/career/master/export');
    const roundTrip = exported.body.revisions[exported.body.revisions.length - 1];
    check(Number(roundTrip.revision) === Number(expected.revision), '重启后再导出仍是同一修订');
    check(signature(roundTrip.facts) === signature(expected.facts), '复导的文件与第一次导入的同源一致');
  }
}

await main();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
