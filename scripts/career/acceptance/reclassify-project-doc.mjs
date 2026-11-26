#!/usr/bin/env node
/**
 * Moves a project 使用说明 out of 基本信息 and into 项目说明.
 *
 * The 68943d8 build read the 供应商考核结算系统 使用说明 as a résumé: its table
 * of contents became a person named "姓名：一、功能清单" and 23 system
 * descriptions were filed under 基本信息. The reader learned to read project
 * documents on their own terms (src/lib/career/project-doc.ts); this script
 * repairs a master résumé that was built before that, and proves the repair:
 *
 *   1. drop every paragraph that came from the project document;
 *   2. import the document again with `context: 'project'`;
 *   3. assert nothing landed in 基本信息, everything landed in 项目说明,
 *      everything is still unconfirmed, and a second import adds nothing.
 *
 * Usage:
 *   node scripts/career/acceptance/reclassify-project-doc.mjs \
 *     --base http://127.0.0.1:3100 --file data/m1/project-doc-供应商考核结算系统.md
 */
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, item, index, all) => {
    if (item.startsWith('--')) pairs.push([item.slice(2), all[index + 1]?.startsWith('--') ? 'true' : (all[index + 1] ?? 'true')]);
    return pairs;
  }, []),
);

const base = (args.base ?? 'http://127.0.0.1:3100').replace(/\/$/, '');
const file = resolve(args.file ?? 'data/m1/project-doc-供应商考核结算系统.md');
const name = basename(file);
const text = readFileSync(file, 'utf8');
const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
};

const call = async (path, init) => {
  const response = await fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
};

const fromDocument = (fact) => (fact.sources ?? []).some((source) => source.file === name);

const master = await call('/api/career/master');
check('母稿可读', master.status === 200, `HTTP ${master.status}`);
if (master.status !== 200) process.exit(2);

const before = master.body;
const stale = before.facts.filter(fromDocument);
check('找到上次误读的段落', stale.length > 0, `${stale.length} 段来自「${name}」`);

const misfiled = stale.filter((fact) => fact.section === '基本信息');
console.log(`  其中落在「基本信息」的：${misfiled.length} 段`);

// 1. Remove what the old reader produced.
const kept = before.facts.filter((fact) => !fromDocument(fact));
const saved = await call('/api/career/master', {
  method: 'PUT',
  body: JSON.stringify({ baseRevision: before.revision, facts: kept, note: `重新归类 ${name}：先移除按简历误读的段落` }),
});
check('移除误读段落', saved.status === 200, `HTTP ${saved.status} rev ${saved.body?.revision ?? '?'}`);
if (saved.status !== 200) process.exit(2);
const afterRemove = saved.body;
check('「基本信息」不再引用项目说明', !afterRemove.facts.some((fact) => fact.section === '基本信息' && fromDocument(fact)));

// 2. Import it again, this time as a project document. `adopt` is sent on
//    purpose: a project document must stay unconfirmed even when the user asked
//    to adopt an ordinary import.
const imported = await call('/api/career/master/import', {
  method: 'POST',
  body: JSON.stringify({ name, text, context: 'project', adopt: true, provisionalLatest: true }),
});
check('以项目说明重新导入', imported.status === 201, `HTTP ${imported.status}`);
if (imported.status !== 201) process.exit(2);
console.log(`  added=${imported.body.added} merged=${imported.body.mergedIntoExisting} waiting=${imported.body.waiting} confirmed=${imported.body.confirmed}`);

const after = await call('/api/career/master');
const added = after.body.facts.filter(fromDocument);
check('全部落在「项目说明」', added.every((fact) => fact.section === '项目说明') && added.length > 0, `${added.length} 段`);
check('没有一段进「基本信息」', !added.some((fact) => fact.section === '基本信息'));
check('没有一段被自动确认', added.every((fact) => fact.confirmed === false && !fact.provisional), `${added.filter((fact) => fact.confirmed).length} 段被确认`);
check('每段标了它是功能还是结论', added.every((fact) => ['系统功能', '本人贡献', '验证结论'].includes(fact.tags?.[0]) ?? false));
check('每段保留了出处', added.every((fact) => fact.sources?.[0]?.file === name && /^第 \d+ 行$/.test(fact.sources?.[0]?.location ?? '')));
check('没有造假出「姓名」', !after.body.facts.some((fact) => fact.section === '基本信息' && fact.group === '姓名' && fact.text.includes('功能清单')));

// 3. The same document again must not double the paragraphs.
const again = await call('/api/career/master/import', { method: 'POST', body: JSON.stringify({ name, text, context: 'project', adopt: true }) });
const doubled = await call('/api/career/master');
const total = doubled.body.facts.filter(fromDocument).length;
check('重复导入不翻倍', again.status === 201 && again.body.added === 0 && total === added.length, `added=${again.body.added} total=${total}`);

const failed = results.filter((item) => !item.ok).length;
console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${results.length - failed}/${results.length}`);
process.exit(failed === 0 ? 0 : 1);
