// Measures the real page count of the Word export for a draft, using Word itself.
//   node data/m1/word-measure.mjs <draftId|resumeId> [outPath]
// Prints: docx bytes, page count, and where the file was written.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:30568';
const id = process.argv[2];
if (!id) throw new Error('usage: node data/m1/word-measure.mjs <draftId|resumeId> [outPath]');
const out = process.argv[3] ?? 'C:/Users/14011/Desktop/岗位简历工作台/data/m1/word-trial/measure.docx';

const call = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${(await res.text()).slice(0, 400)}`);
  return res.status === 204 ? null : res.json();
};

let resumeId = id;
const drafts = await call('GET', '/api/career/drafts');
const asDraft = drafts.find((draft) => draft.id === id);
if (asDraft) resumeId = asDraft.resumeId;
const asResume = drafts.find((draft) => draft.resumeId === id);
const draftInfo = asDraft ?? asResume;

const res = await fetch(`${base}/api/resume/${resumeId}/export?format=docx`);
if (!res.ok) throw new Error(`docx export -> ${res.status}: ${(await res.text()).slice(0, 400)}`);
const bytes = Buffer.from(await res.arrayBuffer());
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, bytes);

const ps = `
$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$doc = $word.Documents.Open('${out.replace(/\//g, '\\')}', $false, $true)
$pages = $doc.ComputeStatistics(2)
Write-Output "PAGES=$pages"
$doc.Close($false)
$word.Quit()
`;
const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
const text = `${run.stdout ?? ''}${run.stderr ?? ''}`;
const pages = text.match(/PAGES=(\d+)/)?.[1];
console.log(`draft=${draftInfo ? `${draftInfo.version} ${draftInfo.company}/${draftInfo.jobTitle} pages=${draftInfo.pageCount}` : '(unknown)'}`);
console.log(`resumeId=${resumeId} docx=${bytes.length} bytes wordPages=${pages ?? `FAILED ${text.slice(0, 300)}`}`);
console.log(`file=${out}`);
