#!/usr/bin/env node
/**
 * Ticket 03: one master revision that tells the truth, then a backup that can
 * put it back.
 *
 *   node scripts/career/acceptance/ticket03-master.mjs --base http://127.0.0.1:30591 \
 *       --project-doc data/m1/project-doc-供应商考核结算系统.md --out data/qa/t03
 *
 * What it changes, and why, is written next to each edit. The personal master
 * is the user's own file; this script only rewrites the paragraphs the third
 * acceptance round found unsupported, and it keeps the old wording in the
 * sources so nothing is lost.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:30591' },
    'project-doc': { type: 'string', default: 'data/m1/project-doc-供应商考核结算系统.md' },
    out: { type: 'string', default: 'data/qa/t03' },
  },
});
const BASE = values.base.replace(/\/$/, '');

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
};

const call = async (path, init) => {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, text };
};
const put = (path, payload) =>
  call(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

const DEPARTURE = '2026-10-15';
const VERIFIABLE = '整理淘宝商户 AI 客服的失败问答样本，按问题类型归类后重写对应 Prompt，并沉淀成可复用的检查清单；';

async function main() {
  const master = (await call('/api/career/master')).body;
  check(Boolean(master?.facts?.length), '读到母简历', `${master?.facts?.length ?? 0} 段`);
  if (!master?.facts?.length) return;

  let facts = JSON.parse(JSON.stringify(master.facts));

  // --- 1. the project document must not live in 基本信息 --------------------
  const misfiled = facts.filter((fact) => (fact.sources ?? []).some((source) => String(source.file).includes('project-doc-')));
  check(misfiled.length > 0, `找到被误归「基本信息」的项目说明（${misfiled.length} 段）`);
  const misfiledIds = new Set(misfiled.map((fact) => fact.id));
  facts = facts.filter((fact) => !misfiledIds.has(fact.id));

  // --- 2. an internship is an internship -----------------------------------
  let internshipMarked = 0;
  for (const fact of facts) {
    const text = `${fact.group ?? ''} ${fact.text ?? ''}`;
    if (!text.includes('游隼')) continue;
    fact.section = '工作经历';
    if (/实习|intern/i.test(text)) {
      fact.entry = { ...(fact.entry ?? {}), internship: true };
      internshipMarked += 1;
    }
  }
  check(internshipMarked > 0, `游隼的经历标成实习（${internshipMarked} 段）`);

  // --- 3. the departure date and the role are two different facts ----------
  const shunfeng = facts.filter((fact) => String(fact.group ?? '').includes('顺丰速运'));
  check(shunfeng.length > 0, `找到顺丰的段落（${shunfeng.length} 段）`);
  for (const fact of shunfeng) {
    fact.group = '2025.07-2026.10 储备网点负责人｜顺丰速运深莞区';
    if (fact.entry) fact.entry = { ...fact.entry, start: '2025.07', end: '2026.10', current: false };
  }
  if (!facts.some((fact) => String(fact.text).includes(`整体离职日：${DEPARTURE}`))) {
    facts.push({
      id: 'manual-departure-20261015',
      section: '工作经历',
      group: '2025.07-2026.10 储备网点负责人｜顺丰速运深莞区',
      block: '2025.07-2026.10 储备网点负责人｜顺丰速运深莞区',
      kind: 'bullet',
      text: `顺丰整体离职日：${DEPARTURE}`,
      tags: ['离职时间'],
      confirmed: true,
      archived: true,
      delivery: 'live',
      numbers: [],
      sources: [{ file: '用户口述 2026-11-27', location: `顺丰整体离职日 ${DEPARTURE}` }],
      note: '离职日与岗位任期分开记录：稿子里只印任职区间，这条供导出与面试追溯。',
    });
  }
  if (!facts.some((fact) => String(fact.text).includes('深莞区储备网点负责人任期'))) {
    facts.push({
      id: 'manual-tenure-shunde',
      section: '工作经历',
      group: '2025.07-2026.10 储备网点负责人｜顺丰速运深莞区',
      block: '2025.07-2026.10 储备网点负责人｜顺丰速运深莞区',
      kind: 'bullet',
      text: '深莞区储备网点负责人任期：2025.07-2026.05',
      tags: ['任职区间'],
      confirmed: true,
      archived: true,
      delivery: 'live',
      numbers: [],
      sources: [{ file: '肖凯网点负责人.docx', location: '第 1 段（原文 2025.07-2026.05）' }],
      note: '岗位任期取自原始材料；整体离职日单独一条，两者不再混写。',
    });
  }

  // --- 4. numbers without a baseline become actions that can be checked ----
  const inflated = facts.filter((fact) => /30\s*%|接管成本/.test(String(fact.text)));
  check(inflated.length > 0, `找到没有基线的数字（${inflated.length} 段）`);
  for (const fact of inflated) {
    const original = String(fact.text);
    fact.text = VERIFIABLE;
    fact.original = original;
    fact.numbers = [];
    fact.sources = [
      ...(fact.sources ?? []),
      { file: '改写说明 2026-11-27', location: `原句「${original}」缺少基线与样本，按工单 03 换成可核的工作动作` },
    ];
  }

  // --- 5. a typo that reaches the printed résumé ---------------------------
  let typoFixed = 0;
  for (const fact of facts) {
    if (String(fact.text).includes('在能用数据')) {
      fact.text = String(fact.text).replace('在能用数据', '能用数据');
      typoFixed += 1;
    }
  }
  check(typoFixed > 0, `修掉「在能用数据」（${typoFixed} 处）`);

  const saved = await put('/api/career/master', { facts, baseRevision: master.revision });
  check(saved.status === 200, '写回母简历', `${saved.status} ${JSON.stringify(saved.body?.error ?? '').slice(0, 160)}`);
  const after = saved.body?.revision ? saved.body : (await call('/api/career/master')).body;
  check(Number(after.revision) > Number(master.revision), `修订号前进（${master.revision} → ${after.revision}）`);
  check(!(after.facts ?? []).some((fact) => (fact.sources ?? []).some((source) => String(source.file).includes('project-doc-'))),
    '基本信息里不再有项目说明的段落');

  // --- 6. read the project document as a project document ------------------
  const text = readFileSync(values['project-doc'], 'utf8');
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/markdown' }), 'project-doc-供应商考核结算系统.md');
  form.append('context', 'project');
  form.append('adopt', 'true');
  const imported = await call('/api/career/master/import', { method: 'POST', body: form });
  check(imported.status === 201 || imported.status === 200, '按项目说明重新导入', `${imported.status} ${JSON.stringify(imported.body).slice(0, 200)}`);
  const importedFacts = (await call('/api/career/master')).body.facts ?? [];
  const projectFacts = importedFacts.filter((fact) => fact.section === '项目说明');
  check(projectFacts.length > 0, `导入后有「项目说明」小节（${projectFacts.length} 段）`);
  check(projectFacts.every((fact) => fact.confirmed === false), '项目说明的段落没有被自动确认');
  check(projectFacts.every((fact) => (fact.tags ?? []).length > 0), '每段都带角色标签', JSON.stringify(projectFacts.map((f) => f.tags)));
  check(!importedFacts.some((fact) => fact.section === '基本信息' && String(fact.text).includes('供应商考核结算系统')),
    '项目说明没有再混进基本信息');

  // --- 7. export the same revision -----------------------------------------
  const exported = await call('/api/career/master/export');
  check(exported.status === 200, '导出交换文件', String(exported.status));
  const exchange = exported.body;
  writeFileSync(`${values.out}-master.json`, JSON.stringify(exchange, null, 2), 'utf8');
  const last = exchange.revisions[exchange.revisions.length - 1];
  check(Number(last.revision) === Number((await call('/api/career/master')).body.revision), '交换文件的最后一版就是当前修订');
  check(!JSON.stringify(exchange).includes('sk-'), '交换文件里没有模型密钥');
  const stashed = last.facts.filter((fact) => fact.archived === true);
  check(stashed.some((fact) => String(fact.text).includes(DEPARTURE)), '离职日在导出的修订里');
  check(stashed.some((fact) => String(fact.text).includes('深莞区储备网点负责人任期')), '岗位任期在导出的修订里');

  console.log(`\n导出：${values.out}-master.json（${basename(values.out)}），最后修订 ${last.revision}，${last.facts.length} 段`);
}

await main();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
