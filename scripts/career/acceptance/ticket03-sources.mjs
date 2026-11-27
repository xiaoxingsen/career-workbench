#!/usr/bin/env node
/**
 * Ticket 03: give the two corrected dates a locatable source.
 *
 * "顺丰整体离职日：2026-10-15" came from the user, and the 深莞区 term from a
 * document we already had. A fact whose source says "x" cannot be checked by
 * the next person, which is the whole point of the fields.
 *
 * Usage: node ticket03-sources.mjs --base http://127.0.0.1:30612
 */
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:30612';
let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

async function json(path, init) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const master = await json('/api/career/master');
check('读到母简历', master.status === 200, `rev ${master.body?.revision}`);
const facts = master.body.facts ?? [];

const resign = facts.find((fact) => /顺丰整体离职日/.test(fact.text));
check('离职日那一句还在', Boolean(resign), resign?.text);

if (resign) {
  resign.sources = [
    { file: '用户口述 2026-11-27', location: '顺丰整体离职日：2026-10-15（用户更正，不是深莞区岗位的结束月）' },
  ];
}

let term = facts.find((fact) => /深莞区.*任期/.test(fact.text));
if (!term) {
  const template = facts.find((fact) => fact.block === '邮箱') ?? facts[0];
  void template; // only a shape reference: the writer rejects half-shaped objects
  term = {
    // Shape copied from a stored fact: the writer normalises fields (block,
    // provisional, ids) and a half-shaped object is a 400, not a default.
    id: 'term-shenduguan-2025-07-2026-05',
    block: '工作经历日期',
    provisional: false,
    section: '基本信息',
    group: '工作经历日期',
    kind: 'bullet',
    text: '深莞区储备网点负责人任期：2025.07-2026.05',
    confirmed: true,
    archived: true,
    tags: [],
    numbers: ['2025.07', '2026.05'],
    sources: [
      { file: '肖凯网点负责人.docx', location: '第 1 段「2025.07-2026.05 储备网点负责人 顺丰速运深莞区」' },
    ],
    delivery: 'unknown',
    note: '与整体离职日分开：岗位原件止于 2026-05，离职日是 2026-10-15。',
  };
  facts.push(term);
}
check('任期那一句有出处', (term.sources ?? []).some((s) => /肖凯网点负责人/.test(s.file)));

const saved = await json('/api/career/master', {
  method: 'PUT',
  body: JSON.stringify({ ...master.body, baseRevision: master.body.revision, facts }),
});
check('写回母简历', saved.status === 200, `HTTP ${saved.status} → rev ${saved.body?.revision}`);
if (saved.status !== 200) {
  console.log(JSON.stringify(saved.body).slice(0, 400));
}

const after = await json('/api/career/master');
const stored = (after.body.facts ?? []).find((fact) => /顺丰整体离职日/.test(fact.text));
check(
  '写回的出处是可定位的',
  (stored?.sources ?? []).some((source) => /2026-11-27/.test(source.file) && /2026-10-15/.test(source.location)),
  JSON.stringify(stored?.sources ?? []),
);
const storedTerm = (after.body.facts ?? []).find((fact) => /深莞区.*任期/.test(fact.text));
check('任期句只留一份', (after.body.facts ?? []).filter((fact) => /深莞区.*任期/.test(fact.text)).length === 1, storedTerm?.text);

console.log(`rev ${after.body.revision} / ${after.body.facts.length} 段`);
process.exit(failures === 0 ? 0 : 1);
