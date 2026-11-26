// Imports the user's own old résumés into the master résumé through the app's
// own routes, then saves the two real jobs. Local only: no model, no key.
//   node data/m1/real-import.mjs http://localhost:3002 [import|jobs|status]
import { readFileSync, readdirSync, statSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3002';
const step = process.argv[3] ?? 'status';
const RÉSUMÉS = 'C:/Users/14011/Desktop/简历/';
const FIXTURES = 'C:/Users/14011/Desktop/岗位简历工作台/docs/career/fixtures/';

async function call(method, path, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(base + path, {
    method,
    headers: body === undefined || isForm ? {} : { 'Content-Type': 'application/json' },
    body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

const draftsOf = async () => {
  const all = [];
  for (const job of await call('GET', '/api/career/jobs')) {
    const drafts = await call('GET', `/api/career/drafts?jobId=${job.id}`);
    const latest = drafts.sort((a, b) => b.version - a.version)[0];
    if (latest) all.push({ job, draft: latest });
  }
  return all;
};

if (step === 'drafts') {
  for (const job of await call('GET', '/api/career/jobs')) {
    const result = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: false, allowProvisional: true });
    const { draft } = result;
    console.log(`\n===== ${job.company} / ${job.title}: draft ${draft.id} v${draft.version} pages=${draft.pageCount} provisional=${draft.provisional} picks=${draft.picks.length}`);
    console.log(`note: ${result.note}`);
    const headerGroup = new Map(draft.facts.filter((fact) => fact.kind === 'header').map((fact) => [fact.group, fact.text]));
    for (const pick of draft.picks) {
      const fact = draft.facts.find((item) => item.id === pick.factId);
      const marks = [fact.provisional ? '暂用' : '', fact.kind].filter(Boolean).join(',');
      const group = fact.kind === 'bullet' ? headerGroup.get(fact.group)?.slice(0, 26) : '';
      console.log(`  [${fact.section}|${marks}] ${group ? `{${group}} ` : ''}${pick.text}`);
      if (pick.reason) console.log(`       ↳ ${pick.reason}`);
    }
    console.log('--- gaps');
    for (const gap of draft.gaps) console.log('  ' + (typeof gap === 'string' ? gap : JSON.stringify(gap)));
    console.log('--- evidence');
    for (const item of draft.evidence) console.log('  ' + JSON.stringify(item).slice(0, 260));
  }
}

if (step === 'fetch') {
  const dir = process.argv[4];
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  for (const { job, draft } of await draftsOf()) {
    const tag = job.company.startsWith('Udesk') ? 'A_Udesk_产品经理' : 'B_新时达具身智能_产品经理';
    for (const format of ['docx', 'pdf']) {
      const res = await fetch(`${base}/api/resume/${draft.resumeId}/export?format=${format}`);
      if (!res.ok) throw new Error(`export ${format}: ${res.status} ${await res.text()}`);
      const file = `${dir}\\预览_待核准_岗位${tag}_v${draft.version}.${format}`;
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      console.log(`${file}  ${(await import('node:fs')).statSync(file).size} bytes`);
    }
  }
}

const status = async () => {
  const master = await call('GET', '/api/career/master');
  if (!master) return console.log('no master yet');
  const visible = master.facts.filter((fact) => !fact.archived);
  console.log(`master rev ${master.revision}: ${master.facts.length} facts, ${visible.length} visible, confirmed ${visible.filter((f) => f.confirmed && !f.provisional).length}, provisional ${visible.filter((f) => f.provisional).length}, waiting ${visible.filter((f) => !f.confirmed && !f.provisional).length}, hidden ${master.facts.length - visible.length}`);
  for (const section of [...new Set(master.facts.map((fact) => fact.section))]) {
    console.log(`  ${section}: ${visible.filter((fact) => fact.section === section).length}`);
  }
  const open = master.conflicts.filter((item) => !item.chosenFactId);
  console.log(`conflicts: ${master.conflicts.length} total, ${open.length} open`);
  for (const item of open) {
    console.log(`  [${item.type}] ${item.subject.slice(0, 40)}`);
    for (const candidate of item.candidates) {
      const provisional = candidate.factIds.some((id) => master.facts.find((fact) => fact.id === id)?.provisional);
      console.log(`     ${provisional ? '[暂用] ' : '       '}${candidate.text.slice(0, 70)}   <${candidate.sources.map((source) => source.file).join(', ')}>`);
    }
  }
  const jobs = await call('GET', '/api/career/jobs');
  for (const job of jobs) {
    console.log(`job ${job.id} ${job.company} / ${job.title}: ${job.requirements.length} requirements, research ${job.research.status}, sources ${job.research.sources.length}, candidates ${job.research.candidates.length}`);
  }
  const drafts = await call('GET', '/api/career/drafts');
  for (const draft of drafts) console.log(`draft ${draft.id} v${draft.version} ${draft.company}/${draft.jobTitle} ${draft.mode} provisional=${draft.provisional} pages=${draft.pageCount} picks=${draft.picks.length}`);
};

if (step === 'status') await status();

if (step === 'import') {
  const files = readdirSync(RÉSUMÉS).filter((name) => /\.(docx|pdf)$/i.test(name)).sort((a, b) => statSync(RÉSUMÉS + a).mtimeMs - statSync(RÉSUMÉS + b).mtimeMs);
  for (const name of files) {
    const form = new FormData();
    const bytes = readFileSync(RÉSUMÉS + name);
    form.append('file', new Blob([bytes]), name);
    form.append('modifiedAt', new Date(statSync(RÉSUMÉS + name).mtimeMs).toISOString());
    form.append('adopt', 'true');
    form.append('provisionalLatest', 'true');
    const result = await call('POST', '/api/career/master/import', form);
    console.log(`${name.padEnd(40)} +${String(result.added).padStart(3)}  merged ${String(result.mergedIntoExisting).padStart(3)}  confirmed ${String(result.confirmed).padStart(3)}  provisional ${result.provisional}  waiting ${String(result.waiting).padStart(3)}  new conflicts ${result.newConflicts.length}${result.warnings.length ? '  W: ' + result.warnings.join(' / ') : ''}`);
  }
  await status();
}

if (step === 'jobs') {
  const jobs = [
    { file: 'A_udesk_产品经理.md', company: 'Udesk（北京沃丰时代数据科技有限公司）', title: '产品经理', link: 'https://huawei.udesk.cn/joinus.html' },
    { file: 'B_新时达具身智能_产品经理.md', company: '新时达（海尔智家·具身智能创业团队）', title: '产品经理', link: 'https://maker.haier.net/client/job/detail/id/10232830', official: 'https://www.stepelectric.com/' },
  ];
  for (const item of jobs) {
    const text = readFileSync(FIXTURES + item.file, 'utf8');
    const body = text.slice(text.indexOf('# 岗位原文') + '# 岗位原文'.length);
    const jd = body.slice(0, body.search(/\r?\n# /) < 0 ? undefined : body.search(/\r?\n# /)).trim();
    const existing = (await call('GET', '/api/career/jobs')).find((job) => job.company === item.company && job.jd === jd);
    const job = existing ?? (await call('POST', '/api/career/jobs', { company: item.company, title: item.title, jd, link: item.link }));
    let research = await call('POST', `/api/career/jobs/${job.id}/research`, {});
    console.log(`${item.company} / ${item.title}: job ${job.id}, ${job.requirements.length} requirements, first lookup ${research.status}; candidates ${research.candidates.length}`);
    // As in the interface: when several sites are offered, confirm the one whose title names the company.
    if (research.status === 'candidates' && item.official) {
      const named = research.candidates.find((candidate) => candidate.url === item.official);
      console.log(`   confirming official site: ${named?.url} | ${named?.title}`);
      research = await call('POST', `/api/career/jobs/${job.id}/research`, { officialLink: item.official });
    }
    console.log(`   research ${research.status}; background ${research.background.length} chars; sources ${research.sources.length}`);
    for (const requirement of job.requirements) console.log(`   [${requirement.kind}] ${requirement.text}`);
    for (const source of research.sources) console.log(`   source ${source.official ? 'official' : 'third-party'} ${source.url} — ${source.title}`);
  }
  await status();
}
