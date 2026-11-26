// Finalizes every job draft on the running app and copies the exported Word +
// PDF into the preview folder the user reviews from.
//
// Finalizing is the app's own step (POST /api/career/drafts/<id>/final): it
// renders Word and PDF from the same stored sections, so the two files are the
// same content by construction, and it records the page count the PDF really has.
//   node data/m1/finalize-export.mjs http://127.0.0.1:30570
import { copyFileSync, mkdirSync, statSync } from 'node:fs';

const base = process.argv[2] ?? 'http://127.0.0.1:30570';
const OUT = 'C:/Users/14011/Desktop/岗位简历工作台/交付/预览_待核准';
const TAGS = { Udesk: '岗位A_Udesk_产品经理', 新时达: '岗位B_新时达具身智能_产品经理' };

const tag = (job) => {
  const key = Object.keys(TAGS).find((name) => job.company.startsWith(name));
  if (key) return TAGS[key];
  // Case D: a job created just for the acceptance run keeps its own name.
  return `岗位C_${job.company.replace(/[（(].*$/, '').replace(/[\\/:*?"<>|]/g, '')}_${job.title}`;
};

mkdirSync(OUT, { recursive: true });

for (const job of await (await fetch(`${base}/api/career/jobs`)).json()) {
  const drafts = await (await fetch(`${base}/api/career/drafts?jobId=${job.id}`)).json();
  const latest = drafts.sort((a, b) => b.version - a.version)[0];
  if (!latest) { console.log(`no draft for ${job.company}`); continue; }

  const res = await fetch(`${base}/api/career/drafts/${latest.id}/final`, { method: 'POST' });
  const text = await res.text();
  if (!res.ok) throw new Error(`final ${job.company} -> ${res.status} ${text.slice(0, 300)}`);
  const fin = JSON.parse(text);
  const dir = process.env.EXPORTS_DIR ?? 'C:/Users/14011/Desktop/岗位简历工作台/data/accept/career-exports';

  const files = [];
  for (const format of ['docx', 'pdf']) {
    const from = `${dir}/${fin.id}.${format}`;
    const to = `${OUT}/预览_待核准_${tag(job)}_v${latest.version}.${format}`;
    copyFileSync(from, to);
    files.push({ to, bytes: statSync(to).size });
  }
  console.log(`${tag(job)} v${latest.version}: picks=${latest.picks.length} provisional=${latest.provisional} pdfPages=${fin.pageCount}`);
  for (const file of files) console.log(`  ${file.to}  ${file.bytes} bytes`);
}
