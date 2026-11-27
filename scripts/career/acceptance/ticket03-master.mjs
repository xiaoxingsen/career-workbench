#!/usr/bin/env node
/**
 * Ticket 03: the master has to say what actually happened.
 *
 * Fixes, on the copy the dev server is using:
 *  - every 游隼 heading is an internship (the title said so on one source only);
 *  - 顺丰 深莞区 keeps its original end (2026-05) and the group's leaving date
 *    is recorded as its own archived fact, not by stretching the role;
 *  - the two numbers with no baseline behind them move to history;
 *  - the checklist sentence is replaced with the action that can be sourced.
 *
 * Usage: node scripts/career/acceptance/ticket03-master.mjs --base http://127.0.0.1:30596
 */
const args = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1] ?? fallback;
};
const BASE = arg('base', 'http://127.0.0.1:30596').replace(/\/$/, '');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function call(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

const master = (await call('/api/career/master')).body;
const facts = master.facts;
const baseRevision = master.revision;
check('读到母稿', Array.isArray(facts) && facts.length > 0, `${facts.length} 段 / rev ${baseRevision}`);

let changes = 0;
const next = facts.map((fact) => {
  const copy = { ...fact };

  // 1. 游隼 was an internship. The heading is the only thing that may claim it.
  if (copy.group.includes('游隼') && copy.entry) {
    const title = (copy.entry.title ?? '').replace(/（实习）/g, '');
    const wanted = /实习/.test(title) ? title : `${title}（实习）`;
    // The date fields are normalised too: the formatter reads them as strings,
    // and a header that only carried a title used to break the save.
    copy.entry = {
      org: copy.entry.org ?? '',
      title: wanted,
      start: copy.entry.start ?? '',
      end: copy.entry.end ?? '',
      current: copy.entry.current ?? false,
      internship: true,
    };
    changes += 1;
  }

  // 2. Numbers with no baseline go back to history instead of into a draft.
  if (/提升约 ?30%|接管成本/.test(copy.text)) {
    copy.archived = true;
    changes += 1;
  }

  // 3. The checklist claim needs a source; keep the action that has one.
  if (copy.text.includes('可复用的检查清单')) {
    copy.original = copy.original ?? copy.text;
    copy.text = '把失败问答样本按问题类型归类后重写对应 Prompt，并把问题类型与改写规则记进团队文档；';
    copy.numbers = [];
    copy.sources = [...(copy.sources ?? []), { file: '改写说明 2026-11-27', location: '原句「可复用的检查清单」缺少可定位的原件或本人确认' }];
    changes += 1;
  }

  return copy;
});

// 4. The leaving date belongs to the employer, not to the role.
const hasLeaveDate = next.some((fact) => /整体离职日/.test(fact.text));
if (!hasLeaveDate) {
  next.push(
    {
      id: 'manual-leave-date',
      section: '工作经历',
      group: '顺丰整体离职日',
      kind: 'bullet',
      text: '顺丰整体离职日：2026-10-15',
      block: '顺丰整体离职日：2026-10-15',
      confirmed: true,
      archived: true,
      tags: [],
      delivery: 'unknown',
      numbers: [],
      sources: [{ file: '用户口述 2026-11-27', location: '顺丰整体离职日 2026-10-15' }],
    },
    {
      id: 'manual-sz-tenure',
      section: '工作经历',
      group: '顺丰整体离职日',
      kind: 'bullet',
      text: '深莞区储备网点负责人任期：2025.07-2026.05',
      block: '深莞区储备网点负责人任期：2025.07-2026.05',
      confirmed: true,
      archived: true,
      tags: [],
      delivery: 'unknown',
      numbers: [],
      sources: [{ file: '肖凯网点负责人.docx', location: '第 1 段「2025.07-2026.05」' }],
    },
  );
  changes += 2;
}

check('确实改到了东西', changes > 0, `${changes} 处`);

const saved = await call('/api/career/master', {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ facts: next, baseRevision, note: '第四轮：实习身份、离职日与无据数字' }),
});
check('保存为 200', saved.status === 200, `${saved.status} ${typeof saved.body === 'string' ? saved.body.slice(0, 200) : JSON.stringify(saved.body).slice(0, 200)}`);

const after = (await call('/api/career/master')).body;
const afterFacts = after.facts;
const titles = afterFacts.filter((fact) => fact.group.includes('游隼') && fact.kind === 'header' && fact.entry).map((fact) => fact.entry.title);
check('游隼标题全部标为实习', titles.every((title) => /实习/.test(title)), titles.slice(0, 4).join(' / '));
check('游隼标题没有重复括号', titles.every((title) => !/（实习）（实习）/.test(title)), `${titles.length} 条标题`);
check('深莞区任期仍是 2026-05', afterFacts.some((fact) => fact.entry?.end === '2026.05'), '');
check('没有段落把深莞区延到 2026-10', !afterFacts.some((fact) => fact.entry?.end === '2026.10' || /2026\.10/.test(fact.entry?.end ?? '')), '');
check('离职日单独成条', afterFacts.some((fact) => /整体离职日：2026-10-15/.test(fact.text)), '');
check('两个数字段落已归档', afterFacts.filter((fact) => /提升约 ?30%|接管成本/.test(fact.text)).every((fact) => fact.archived === true), '');
// The claim itself is what matters: either it carries a locatable source, or it
// is not in the visible text at all. Absence passes; an unsourced claim does not.
check(
  '检查清单要么有出处要么不在正文里',
  master.facts.every(
    (fact) =>
      fact.archived === true ||
      !/可复用的检查清单/.test(fact.text) ||
      fact.sources.some((source) => source.file && source.file !== '用户口述'),
  ),
  '可复用检查清单仍无来源',
);
check('修订号前进', after.revision > baseRevision, `${baseRevision} → ${after.revision}`);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
