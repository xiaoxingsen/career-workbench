// Applies the two decisions the user approved for this run, through the app's own routes:
//   1. every open master conflict is settled by the wording of the most recently modified
//      source file (the rule the user approved: "暂用最近文件的写法");
//   2. the one 荣耀登峰赛 paragraph that says "参与" is dropped so the honours wording is
//      uniformly "独立设计" (the other three sources already say 独立/独自).
// Local only: no model, no key.
//   node data/m1/apply-decisions.mjs http://127.0.0.1:30568 [dry]
const base = process.argv[2] ?? 'http://127.0.0.1:30568';
const dry = process.argv[3] === 'dry';

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data).slice(0, 400)}`);
  return data;
}

const newest = (candidate) =>
  candidate.sources.reduce((max, s) => Math.max(max, Date.parse(s.modifiedAt) || 0), 0);

const master = await call('GET', '/api/career/master');
console.log(`master rev ${master.revision}: ${master.facts.length} facts, ${master.conflicts.length} conflicts`);

for (const conflict of master.conflicts) {
  if (conflict.resolution) {
    console.log(`\n[skip, already settled] ${conflict.type} ${conflict.subject}`);
    continue;
  }
  const ranked = [...conflict.candidates].sort((a, b) => {
    const byDate = newest(b) - newest(a);
    return byDate !== 0 ? byDate : b.sources.length - a.sources.length;
  });
  const winner = ranked[0];
  const runnerUp = ranked[1];
  console.log(`\n[${conflict.type}] ${conflict.subject}`);
  for (const candidate of ranked) {
    const stamp = new Date(newest(candidate)).toISOString().slice(0, 10);
    console.log(`   ${candidate === winner ? '→' : ' '} ${stamp} ${candidate.factIds.length}fact ${candidate.text.slice(0, 70)}`);
  }
  if (runnerUp && newest(winner) === newest(runnerUp)) {
    console.log(`   ! tie on timestamp, broke by source count`);
  }
  if (!dry) {
    const resolved = await call('POST', '/api/career/master/resolve', {
      conflictId: conflict.id,
      factIds: winner.factIds,
    });
    console.log(`   settled at revision ${resolved.revision ?? '?'}`);
  }
}

// 2. unify the honours wording: drop the only paragraph that calls the work "参与"
let latest = await call('GET', '/api/career/master');
const outlier = latest.facts.find((f) => f.text.includes('登峰') && f.text.startsWith('参与'));
if (!outlier) {
  console.log('\n[登峰赛] no 参与 paragraph left');
} else {
  console.log(`\n[登峰赛] dropping ${outlier.id}: ${outlier.text.slice(0, 60)}…`);
  if (!dry) {
    const kept = latest.facts.filter((f) => f.id !== outlier.id);
    const saved = await call('PUT', '/api/career/master', {
      baseRevision: latest.revision,
      facts: kept,
      note: `统一“荣耀登峰赛”表述为独立设计：删除仅此一处写“参与”的重复段落（其余三处已覆盖同一事实）。`,
      provisionalLatest: true,
    });
    console.log(`   saved as revision ${saved.revision}, ${saved.facts.length} facts`);
  }
}

latest = await call('GET', '/api/career/master');
const open = latest.conflicts.filter((c) => !c.resolution);
const provisional = latest.facts.filter((f) => f.provisional && f.confirmed !== true).length;
console.log(`\nfinal: revision ${latest.revision}, ${latest.facts.length} facts, ${open.length} open conflicts, ${provisional} provisional`);
for (const c of latest.conflicts) {
  console.log(`   [${c.resolution ? 'settled' : 'open'}] ${c.type} ${c.subject} -> ${c.resolution?.text?.slice(0, 50) ?? ''}`);
}
