#!/usr/bin/env node
/**
 * Ticket 02: the full editor and the per-sentence editor must not undo each
 * other, and a sentence typed by hand must stay put.
 *
 *   node scripts/career/acceptance/ticket02-editors.mjs --base http://127.0.0.1:30590
 *
 * Synthetic data only: the draft is generated from whatever master the server
 * holds, and every sentence used here is invented for the test.
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { base: { type: 'string', default: 'http://127.0.0.1:30590' } },
});
const BASE = values.base.replace(/\/$/, '');

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
};

const call = async (path, init) => {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
};
const post = (path, payload) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
const put = (path, payload) =>
  call(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });

const MANUAL = '整理过 12 个网点的派件时效报表，并把异常件按原因归类。';
const REWORDED = '负责把每日运营数据整理成周报，跟进异常单的处理进度，每周复盘一次。';

const workSection = (sections) => sections.find((section) => section.type === 'work_experience' && section.visible !== false);
const bulletsOf = (section) => {
  const items = section?.content?.items ?? [];
  return items.flatMap((item, itemIndex) => (item.highlights ?? []).map((line) => ({ itemIndex, line })));
};
const allHighlightText = (sections) =>
  (sections ?? [])
    .flatMap((section) => section?.content?.items ?? [])
    .flatMap((item) => item.highlights ?? [])
    .join('\n');

async function main() {
  const master = await call('/api/career/master');
  const facts = master.body?.facts ?? [];
  check(facts.length > 0, '服务器上有一份母简历', `${master.status} ${facts.length} 段`);
  if (facts.length === 0) return;

  const job = await post('/api/career/jobs', {
    company: '合成交替验证公司',
    title: '产品经理',
    jd: '岗位职责\n1. 负责运营数据的整理与复盘。\n\n任职要求\n1. 两年以上数据相关经验。',
  });
  check(job.status === 201, '新建合成岗位', String(job.status));
  const jobId = job.body?.id;
  const created = await post(`/api/career/jobs/${jobId}/drafts`, { pages: 0, allowModel: false, allowProvisional: true });
  check(created.status === 201, '生成稿件', `${created.status} ${JSON.stringify(created.body).slice(0, 160)}`);
  const draft0 = created.body?.draft;
  const draftId = draft0?.id;
  const resumeId = draft0?.resumeId;
  check(Boolean(draftId && resumeId), '稿件带 resumeId', JSON.stringify({ draftId, resumeId }));

  // --- 1. the full editor adds a duty --------------------------------------
  let draft = (await call(`/api/career/drafts/${draftId}`)).body;
  const resume0 = (await call(`/api/resume/${resumeId}`)).body;
  const sections0 = JSON.parse(JSON.stringify(resume0.sections ?? []));
  const work = workSection(sections0);
  check(Boolean(work), '稿件里有工作经历小节');
  const items = work.content.items;
  const target = items.find((item) => (item.highlights ?? []).length > 0) ?? items[0];
  check(Boolean(target), '工作经历里至少有一个条目');
  // The first duty of the entry is the one the sentence editor will touch later.
  const firstDuty = target.highlights[0];
  target.highlights = [...target.highlights, MANUAL];

  const savedFull = await put(`/api/resume/${resumeId}`, {
    sections: sections0,
    expectedUpdatedAt: draft.updatedAt,
  });
  check(savedFull.status === 200, '完整编辑器保存（新增一句）', `${savedFull.status} ${JSON.stringify(savedFull.body).slice(0, 160)}`);

  draft = (await call(`/api/career/drafts/${draftId}`)).body;
  const addedIds = (draft.overrides?.added ?? []).map((item) => item.id);
  check(addedIds.length === 1, '新句子记成一个「手工新增」条目', JSON.stringify(draft.overrides?.added ?? []).slice(0, 200));
  check((draft.overrides?.added ?? [])[0]?.text === MANUAL, '记下的正是那句话');
  check(addedIds[0]?.startsWith('manual-'), '手工句子有稳定 id', addedIds[0]);

  // --- 2. the sentence editor rewrites a different sentence ----------------
  const firstPick = (draft.picks ?? []).find((pick) => pick.text === firstDuty);
  check(Boolean(firstPick), '逐段编辑器能找到那句原文', JSON.stringify((draft.picks ?? []).map((p) => p.text).slice(0, 3)));
  const revised = await put(`/api/career/drafts/${draftId}`, {
    edits: { [firstPick.factId]: REWORDED },
    expectedUpdatedAt: draft.updatedAt,
  });
  check(revised.status === 200, '逐段编辑器保存（改写另一句）', `${revised.status} ${JSON.stringify(revised.body?.error ?? '').slice(0, 120)}`);

  // --- 3. the rebuild must keep both ---------------------------------------
  const rebuilt = (await call(`/api/career/drafts/${draftId}`)).body;
  // The sections live on the résumé row the draft points at, not on the draft.
  const rebuiltResume = (await call(`/api/resume/${resumeId}`)).body;
  const text = allHighlightText(rebuiltResume.sections ?? []);
  check(text.includes(MANUAL), '重建后手工新增的句子还在', text.slice(0, 160));
  check(text.includes(REWORDED), '重建后改写的那句是新写法', text.slice(0, 160));
  check(!text.includes(firstDuty), '重建后不再出现被改写前的原句');
  check((rebuilt.overrides?.added ?? []).length === 1, '重建没有把手工句子变成两份');

  // --- 4. saving the same thing twice adds nothing -------------------------
  const again = await put(`/api/career/drafts/${draftId}`, {
    added: [{ id: addedIds[0], section: '工作经历', group: (rebuilt.overrides?.added ?? [])[0]?.group, text: MANUAL }],
    expectedUpdatedAt: rebuilt.updatedAt,
  });
  check(again.status === 200, '重复保存同一句', String(again.status));
  const afterAgain = (await call(`/api/career/drafts/${draftId}`)).body;
  check((afterAgain.overrides?.added ?? []).length === 1, '重复保存没有多出一份', String((afterAgain.overrides?.added ?? []).length));

  // --- 5. a stale window is refused, and its text is kept on the page ------
  const stale = await put(`/api/career/drafts/${draftId}`, {
    edits: { [firstPick.factId]: `${REWORDED}（另一个窗口）` },
    expectedUpdatedAt: rebuilt.createdAt,
  });
  check(stale.status === 409, '旧窗口的保存被拒绝（409）', `${stale.status} ${JSON.stringify(stale.body).slice(0, 160)}`);
  check(typeof stale.body?.serverRevision === 'string', '拒绝时带回服务器上的版本', JSON.stringify(stale.body).slice(0, 160));
  const untouched = (await call(`/api/career/drafts/${draftId}`)).body;
  check((untouched.overrides?.edits ?? {})[firstPick.factId] === REWORDED, '被拒绝的保存没有写进库');

  // --- 6. deleting a sentence in the full editor sticks ---------------------
  const resumeNow = (await call(`/api/resume/${resumeId}`)).body;
  const sectionsNow = JSON.parse(JSON.stringify(resumeNow.sections ?? []));
  const workNow = workSection(sectionsNow);
  const holder = workNow.content.items.find((item) => (item.highlights ?? []).includes(MANUAL));
  check(Boolean(holder), '重建后仍能找到手工那句所在的条目');
  holder.highlights = holder.highlights.filter((line) => line !== MANUAL);
  const deleted = await put(`/api/resume/${resumeId}`, { sections: sectionsNow, expectedUpdatedAt: untouched.updatedAt });
  check(deleted.status === 200, '完整编辑器删掉手工那句', String(deleted.status));
  const afterDelete = (await call(`/api/career/drafts/${draftId}`)).body;
  check((afterDelete.overrides?.added ?? []).length === 0, '删掉的手工句不再出现在稿件里', JSON.stringify(afterDelete.overrides?.added ?? {}).slice(0, 160));

  // --- 7. an old draft without sentence ids still saves --------------------
  const legacy = (await call(`/api/resume/${resumeId}`)).body;
  const legacySections = JSON.parse(JSON.stringify(legacy.sections ?? []));
  for (const section of legacySections) {
    for (const item of section?.content?.items ?? []) item.id = undefined;
  }
  const legacySave = await put(`/api/resume/${resumeId}`, { sections: legacySections });
  check(legacySave.status === 200, '没有句级 id 的旧结构也能保存', `${legacySave.status} ${JSON.stringify(legacySave.body).slice(0, 120)}`);
}

await main();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
