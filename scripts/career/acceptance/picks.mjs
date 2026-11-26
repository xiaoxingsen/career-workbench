// Read-only: list every paragraph of the latest draft of a job with whether it
// was chosen, to see why a paragraph is in or out.
//   node data/m1/picks.mjs http://localhost:3001 [text to look for]
const base = process.argv[2] ?? 'http://localhost:3001';
const needle = process.argv[3] ?? '客服工单';

async function get(path) {
  const res = await fetch(base + path);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

let job;
let draft;
for (const candidate of await get('/api/career/jobs')) {
  const latest = (await get(`/api/career/drafts?jobId=${candidate.id}`)).sort((a, b) => b.version - a.version)[0];
  if (latest) { job = candidate; draft = latest; }
}
if (!draft) throw new Error('no draft in any job');
console.log(`job ${job.company} / ${job.title}; draft v${draft.version}; picks ${draft.picks.length}; pages ${draft.pageCount}`);
console.log('requirements:');
for (const requirement of job.requirements) console.log(`  [${requirement.kind}] ${requirement.text}  concepts=${requirement.concepts.join(',')}`);
const chosen = new Map(draft.picks.map((pick) => [pick.factId, pick]));
for (const fact of draft.facts) {
  const pick = chosen.get(fact.id);
  const flags = [fact.confirmed ? 'confirmed' : '', fact.provisional ? 'provisional' : '', fact.archived ? 'archived' : '', fact.delivery].filter(Boolean).join(',');
  console.log(`${pick ? 'IN ' : 'out'} ${fact.id} [${fact.section}|${fact.kind}|${flags}] ${fact.text.slice(0, 60)}${fact.text.includes(needle) ? '   <== ' + needle : ''}`);
  if (pick) console.log(`       reason: ${pick.reason}`);
}
