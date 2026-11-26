// Inspects specific paragraphs of the master résumé while checking merge results.
//   node data/m1/inspect.mjs http://localhost:3002 <regex>
const master = await (await fetch(`${process.argv[2] ?? 'http://localhost:3002'}/api/career/master`)).json();
const pattern = new RegExp(process.argv[3] ?? '.');
const compact = (fact) => `${fact.id.slice(0, 6)} [${fact.section}|${fact.kind}] confirmed=${fact.confirmed} provisional=${!!fact.provisional} archived=${!!fact.archived} delivery=${fact.delivery}\n     group: ${fact.group}\n     text:  ${fact.text.slice(0, 90)}\n     block: ${fact.block.slice(0, 60)}\n     from:  ${fact.sources.map((source) => `${source.file}${source.location ? '#' + source.location : ''}`).join(', ')}${fact.note ? `\n     note:  ${fact.note}` : ''}`;
console.log('--- facts');
for (const fact of master.facts) if (pattern.test(fact.text) || pattern.test(fact.group)) console.log(compact(fact));
console.log('--- conflicts');
for (const item of master.conflicts) {
  if (!item.candidates.some((candidate) => pattern.test(candidate.text))) continue;
  console.log(`[${item.type}] ${item.subject} chosen=${item.chosenFactId ?? '-'}`);
  for (const candidate of item.candidates) {
    const fact = master.facts.find((item) => item.id === candidate.factIds[0]);
    console.log(`   ${fact ? compact(fact) : candidate.text}`);
  }
}
console.log('keys of a fact:', Object.keys(master.facts[0]).join(', '));
console.log('keys of a conflict:', Object.keys(master.conflicts[0] ?? {}).join(', '));
