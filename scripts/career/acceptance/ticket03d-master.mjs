#!/usr/bin/env node
/**
 * Put the project-document lines back where they belong.
 *
 * The fifth-round report found the delivered master (revision 25/26) carrying 23
 * lines from 供应商考核结算系统 under 基本信息, confirmed, with the document's own
 * wording — which is how a system feature ends up printed as if it were the
 * candidate's job. Those lines are re-filed as 项目说明, marked unconfirmed and
 * tagged with the role the document implies, and one typo is corrected.
 *
 * The archive entries for the group leaving date and the depot tenure are kept
 * as separate, sourced facts: 2026-10-15 belongs to 顺丰 as a whole, 2026-05 to
 * the 深莞区 role.
 *
 *   node scripts/career/acceptance/ticket03d-master.mjs --base http://127.0.0.1:30631
 */
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const base = arg('--base', 'http://127.0.0.1:30631');

let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const call = async (path, init) => {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

const FIRST_PERSON = /(^|[，。；、\s])(我|本人)\s*(负责|主导|设计|实现|参与|完成|搭建|推动)/;
const VERIFIED = /(验证|测试|用例|通过率|单测|回归|覆盖|验收|已跑通)/;
const roleOf = (text) => (VERIFIED.test(text) ? '验证结论' : FIRST_PERSON.test(text) ? '本人贡献' : '系统功能');
const isProjectDoc = (fact) => (fact.sources ?? []).some((source) => (source.file ?? '').includes('project-doc'));

const before = await call('/api/career/master');
if (before.status !== 200) {
  console.error(`✗ cannot read the master (${before.status})`);
  process.exit(2);
}
const master = before.body;
const facts = master.facts ?? [];
console.log(`before: revision ${master.revision}, ${facts.length} facts`);

const wrong = facts.filter((fact) => isProjectDoc(fact) && fact.section !== '项目说明');
const typo = facts.filter((fact) => (fact.text ?? '').includes('在能用数据'));
console.log(`  ${wrong.length} project-document lines sit in another section, ${typo.length} carry the typo`);

// «在能用数据» reads as a stutter; the sentence wants «能用数据».
const TYPO_FIX = '在能用数据';
const next = facts.map((fact) => {
  let updated = fact;
  if (isProjectDoc(fact) && fact.section !== '项目说明') {
    const role = roleOf(fact.text ?? '');
    updated = {
      ...updated,
      section: '项目说明',
      group: `${fact.group || '供应商考核结算系统'}｜${role}`,
      kind: 'bullet',
      tags: [role],
      confirmed: false,
      provisional: true,
      note:
        role === '系统功能'
          ? '文档描述的系统功能，未标明由你完成；确认后才进岗位稿。'
          : role === '验证结论'
            ? '文档里的验证结论，未标明由你完成；确认后才进岗位稿。'
            : '文档里以第一人称描述的工作；确认后才进岗位稿。',
    };
  }
  if ((updated.text ?? '').includes(TYPO_FIX)) {
    const text = updated.text.replace(TYPO_FIX, '能用数据');
    updated = { ...updated, text, ...(updated.original ? {} : { original: updated.text }) };
  }
  return updated;
});

// The dates the user corrected, kept as history rather than as the role's dates.
const hasFact = (needle) => next.some((fact) => (fact.text ?? '').includes(needle));
if (!hasFact('顺丰整体离职日')) {
  next.push({
    id: 'fact-leave-20261015',
    section: '基本信息',
    group: '工作经历',
    kind: 'bullet',
    text: '顺丰整体离职日：2026-10-15',
    original: '顺丰整体离职日：2026-10-15',
    block: '',
    tags: ['日期'],
    confirmed: true,
    provisional: false,
    archived: true,
    delivery: 'unknown',
    numbers: ['2026-10-15'],
    note: '用户更正：这是与顺丰的劳动关系结束日，不是深莞区岗位的结束月。',
    sources: [{ file: '用户口述 2026-11-27', location: '顺丰整体离职日：2026-10-15' }],
  });
}
if (!hasFact('深莞区储备网点负责人任期')) {
  next.push({
    id: 'fact-tenure-202507-202605',
    section: '基本信息',
    group: '工作经历',
    kind: 'bullet',
    text: '深莞区储备网点负责人任期：2025.07-2026.05',
    original: '深莞区储备网点负责人任期：2025.07-2026.05',
    block: '',
    tags: ['日期'],
    confirmed: true,
    provisional: false,
    archived: true,
    delivery: 'unknown',
    numbers: ['2025.07', '2026.05'],
    note: '岗位原件止于 2026-05；与集团离职日分开记录。',
    sources: [{ file: '肖凯网点负责人.docx', location: '第 1 段（2025.07-2026.05 储备网点负责人）' }],
  });
}

// The 深莞区 entry itself must still end in May, not in October.
const depot = next.filter((fact) => fact.entry && String(fact.entry.org ?? '').includes('顺丰'));
for (const fact of depot) {
  if (fact.entry?.end && fact.entry.end !== '2026-05') {
    fact.entry = { ...fact.entry, end: '2026-05' };
  }
}

const put = await call('/api/career/master', {
  method: 'PUT',
  body: JSON.stringify({ ...master, facts: next, baseRevision: master.revision }),
});
check('the corrected master is stored', put.status === 200, `${put.status}`);

const after = await call('/api/career/master');
const stored = after.body;
const storedFacts = stored.facts ?? [];
const stillWrong = storedFacts.filter((fact) => isProjectDoc(fact) && fact.section !== '项目说明');
check('no project-document line is left in another section', stillWrong.length === 0, `${stillWrong.length}`);
const projectLines = storedFacts.filter((fact) => fact.section === '项目说明');
check('they are now 项目说明', projectLines.length >= 23, `${projectLines.length}`);
check(
  'they do not claim to be confirmed',
  projectLines.every((fact) => fact.section !== '项目说明' || (fact.confirmed === false && fact.provisional === true)),
);
check('the typo is gone', storedFacts.every((fact) => !(fact.text ?? '').includes(TYPO_FIX)));
check('the group leaving date is archived', storedFacts.some((fact) => fact.archived && (fact.text ?? '').includes('2026-10-15')));
const depotStored = storedFacts.filter((fact) => fact.entry && String(fact.entry.org ?? '').includes('顺丰'));
check('the depot role still ends in 2026-05', depotStored.every((fact) => fact.entry.end === '2026-05'), depotStored.map((f) => f.entry.end).join(','));
check('the internship is still marked as one', storedFacts.filter((fact) => fact.entry?.internship).length >= 3);
console.log(`after: revision ${stored.revision}, ${storedFacts.length} facts`);

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
