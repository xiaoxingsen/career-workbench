// Adds the 供应商考核结算系统 description to the master résumé.
//
// The user approved importing only the "功能清单" and "验证状态" sections (the
// rest of that document is step-by-step operating hints, which would land as
// ~100 paragraphs needing review). The trimmed file is committed next to this
// script so the imported text is auditable.
//   node data/m1/import-project-doc.mjs http://127.0.0.1:30568
import { readFileSync, statSync } from 'node:fs';

const base = process.argv[2] ?? 'http://127.0.0.1:30568';
const FILE = 'C:/Users/14011/Desktop/岗位简历工作台/data/m1/project-doc-供应商考核结算系统.md';

const form = new FormData();
form.append('file', new Blob([readFileSync(FILE)]), FILE.split('/').pop());
form.append('modifiedAt', new Date(statSync(FILE).mtimeMs).toISOString());
form.append('adopt', 'true');
form.append('provisionalLatest', 'true');

const res = await fetch(`${base}/api/career/master/import`, { method: 'POST', body: form });
const text = await res.text();
if (!res.ok) throw new Error(`import -> ${res.status} ${text.slice(0, 400)}`);
const result = JSON.parse(text);
console.log(`added ${result.added}  merged ${result.mergedIntoExisting}  confirmed ${result.confirmed}  provisional ${result.provisional}  waiting ${result.waiting}  new conflicts ${result.newConflicts.length}`);
if (result.warnings?.length) console.log('warnings:', result.warnings.join(' / '));
for (const conflict of result.newConflicts) console.log(`  [${conflict.type}] ${conflict.subject}`);
