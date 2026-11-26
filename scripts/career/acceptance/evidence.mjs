// Read-only: for the latest draft of every job, list each requirement with the
// kind of evidence the material gives for it.
//   node data/m1/evidence.mjs http://localhost:3002
const base = process.argv[2] ?? 'http://localhost:3002';

async function get(path) {
  const res = await fetch(base + path);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

for (const job of await get('/api/career/jobs')) {
  const latest = (await get(`/api/career/drafts?jobId=${job.id}`)).sort((a, b) => b.version - a.version)[0];
  console.log(`\n===== ${job.company} / ${job.title}  (v${latest?.version ?? '-'})`);
  for (const requirement of job.requirements) {
    const item = latest?.evidence.find((entry) => entry.requirementId === requirement.id);
    console.log(`[${requirement.kind}] ${requirement.text}`);
    console.log(`     => ${item ? `${item.type} (${item.factIds.length} 段) ${item.note}` : '无判定'}`);
  }
  const facts = new Map((latest?.facts ?? []).map((fact) => [fact.id, fact]));
  for (const item of latest?.evidence ?? []) {
    if (item.type !== 'direct') continue;
    const texts = item.factIds.map((id) => facts.get(id)?.text ?? '?');
    console.log(`\n-- 直接对应的段落 (${texts.length}):`);
    for (const text of texts) console.log(`   · ${text.slice(0, 70)}`);
  }
}
