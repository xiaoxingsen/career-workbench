// Splits one glued work-history heading into role and company.
//
// The winning "most recent file wins" wording for 顺丰 was
// `2025.07-2026.05储备网点负责人顺丰速运深莞区`: the source .docx had role and
// company in the same cell, so no separator ever existed. The importer can only
// guess where the role ends, so it left `entry.org` empty and the draft printed
// the whole heading twice — once as position, once as company.
//
// This rewrites the paragraph with the pipe separator the importer understands,
// keeping the original words and dates untouched.
import { createRequire } from 'node:module';
const require = createRequire('C:/Users/14011/Desktop/岗位简历工作台/package.json');

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3100';
const FACT_ID = 'fea499f5973a61ae';
const ORG = '顺丰速运深莞区';
const ROLE = '储备网点负责人';
const START = '2025.07';
const END = '2026.05';
const TEXT = `${START}-${END} ${ROLE}｜${ORG}`;

const master = await (await fetch(`${BASE}/api/career/master`)).json();
const facts = master.facts.map((fact) => {
  if (fact.id !== FACT_ID) return fact;
  return {
    ...fact,
    text: TEXT,
    block: TEXT,
    entry: { org: ORG, title: ROLE, start: START, end: END, current: false },
  };
});

const before = master.facts.find((fact) => fact.id === FACT_ID);
if (!before) throw new Error(`fact ${FACT_ID} not found`);
console.log('before:', JSON.stringify({ text: before.text, entry: before.entry }));

const res = await fetch(`${BASE}/api/career/master`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ baseRevision: master.revision, facts }),
});
if (!res.ok) throw new Error(`PUT failed: ${res.status} ${await res.text()}`);
const saved = await res.json();
const after = saved.facts.find((fact) => fact.text === TEXT);
console.log('after:', JSON.stringify({ revision: saved.revision, found: Boolean(after), entry: after?.entry }));
