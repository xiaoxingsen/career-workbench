#!/usr/bin/env node
/**
 * Can the delivered history be reopened somewhere else?
 *
 * The fifth round found that the delivered JSON/DB carried the master but not the
 * jobs, drafts and finals, so 9 ids and 6 downloads could not be recovered. This
 * script records those ids and the bytes of every download from the instance that
 * produced them, and then checks them again on an instance started from a copy of
 * the database in another directory.
 *
 *   node scripts/career/acceptance/ticket03e-portable.mjs --base http://127.0.0.1:30631 \
 *     --phase record --state data/qa/r5/portable/state.json --out data/qa/r5/portable/source
 *   node scripts/career/acceptance/ticket03e-portable.mjs --base http://127.0.0.1:30632 \
 *     --phase verify --state data/qa/r5/portable/state.json --out data/qa/r5/portable/target
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const base = arg('--base', 'http://127.0.0.1:30631');
const phase = arg('--phase', 'record');
const statePath = arg('--state', 'data/qa/r5/portable/state.json');
const outDir = arg('--out', 'data/qa/r5/portable/source');
mkdirSync(outDir, { recursive: true });

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const get = async (path) => {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers };
};
const json = async (path) => {
  const response = await get(path);
  return { status: response.status, body: JSON.parse(response.bytes.toString('utf8')) };
};

let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const jobs = (await json('/api/career/jobs')).body;
const drafts = (await json('/api/career/drafts')).body;
const finals = (await json('/api/career/finals')).body;
const jobsList = Array.isArray(jobs) ? jobs : (jobs?.jobs ?? []);
const draftsList = Array.isArray(drafts) ? drafts : (drafts?.drafts ?? []);
const finalsList = Array.isArray(finals) ? finals : (finals?.finals ?? []);
console.log(`instance: ${jobsList.length} jobs, ${draftsList.length} drafts, ${finalsList.length} finals`);

if (phase === 'record') {
  const chosen = finalsList.slice(0, 3);
  const state = {
    base,
    jobs: jobsList.map((job) => ({ id: job.id, company: job.company, title: job.title })),
    drafts: draftsList.map((draft) => ({ id: draft.id, jobId: draft.jobId, revision: draft.revision })),
    finals: chosen.map((final) => ({ id: final.id, jobId: final.jobId, version: final.version })),
    files: [],
  };
  for (const final of chosen) {
    for (const format of ['docx', 'pdf']) {
      const file = await get(`/api/career/finals/${final.id}/download?format=${format}`);
      if (file.status !== 200) {
        check(`download ${format} of ${final.id.slice(0, 8)}`, false, `${file.status}`);
        continue;
      }
      const name = `${final.id}.${format}`;
      writeFileSync(join(outDir, name), file.bytes);
      state.files.push({ finalId: final.id, format, name, bytes: file.bytes.length, sha256: sha(file.bytes) });
      check(`recorded ${final.company ?? ''} ${format}`, true, `${file.bytes.length} bytes`);
    }
  }
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(`state: ${statePath}`);
} else {
  if (!existsSync(statePath)) {
    console.error(`✗ no state at ${statePath}; run --phase record first`);
    process.exit(2);
  }
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  const jobIds = new Set(jobsList.map((job) => job.id));
  const draftIds = new Set(draftsList.map((draft) => draft.id));
  const finalIds = new Set(finalsList.map((final) => final.id));
  check(
    'all recorded jobs reopened',
    state.jobs.every((job) => jobIds.has(job.id)),
    `${state.jobs.filter((job) => jobIds.has(job.id)).length}/${state.jobs.length}`,
  );
  check(
    'all recorded drafts reopened',
    state.drafts.every((draft) => draftIds.has(draft.id)),
    `${state.drafts.filter((draft) => draftIds.has(draft.id)).length}/${state.drafts.length}`,
  );
  check(
    'all recorded finals reopened',
    state.finals.every((final) => finalIds.has(final.id)),
    `${state.finals.filter((final) => finalIds.has(final.id)).length}/${state.finals.length}`,
  );
  for (const file of state.files) {
    const response = await get(`/api/career/finals/${file.finalId}/download?format=${file.format}`);
    const same = response.status === 200 && sha(response.bytes) === file.sha256;
    if (response.status === 200) writeFileSync(join(outDir, file.name), response.bytes);
    check(`re-downloaded ${file.format} is byte-identical`, same, `${response.status} ${response.bytes.length} bytes`);
  }
  writeFileSync(join(outDir, 'state.json'), JSON.stringify(state, null, 2));
}

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
