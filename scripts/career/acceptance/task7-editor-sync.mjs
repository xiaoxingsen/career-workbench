#!/usr/bin/env node
/**
 * Task 7 acceptance: the full editor and the per-sentence editor must not undo
 * each other, and the entry ids they address must be stable.
 *
 * Runs against a live server (packaged app or `next dev`) holding a copy of the
 * acceptance database. No model call: everything is local selection.
 *
 *   node scripts/career/acceptance/task7-editor-sync.mjs --base http://127.0.0.1:30576
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:30576' },
    job: { type: 'string', default: '' },
  },
});
const BASE = values.base.replace(/\/$/, '');

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
};
const json = async (path, init) => {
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

async function main() {
  const jobs = await json('/api/career/jobs');
  const jobsList = Array.isArray(jobs.body) ? jobs.body : (jobs.body?.jobs ?? []);
  check(jobs.status === 200 && Array.isArray(jobsList), '读取岗位列表', String(jobs.status));
  const job = values.job ? jobsList.find((row) => row.id === values.job) : jobsList[0];
  if (!job) {
    check(false, '至少有一个岗位可用于验收');
    return;
  }
  console.log(`  岗位：${job.company} / ${job.title} (${job.id})`);

  const created = await json(`/api/career/jobs/${job.id}/drafts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pages: 1, allowModel: false, allowProvisional: true }),
  });
  check(created.status === 201, '生成一版稿件', `${created.status} ${JSON.stringify(created.body).slice(0, 160)}`);
  const draftId = created.body?.draft?.id;
  if (!draftId) return;

  const draft = await json(`/api/career/drafts/${draftId}`);
  const draftBody = draft.body?.draft ?? draft.body ?? {};
  const resumeId = draftBody.resumeId ?? draft.body?.resumeId;
  check(Boolean(resumeId), '稿件带 resumeId', String(resumeId));
  const resume = await json(`/api/resume/${resumeId}`);
  const sections = resume.body?.sections ?? [];
  check(sections.length > 0, '读取简历章节', String(sections.length));

  // Every item id must be a fact id: unique, and not a positional string.
  const ids = [];
  for (const section of sections) {
    for (const item of section.content?.items ?? []) ids.push(item.id);
  }
  check(ids.length > 0, '章节里有条目', String(ids.length));
  check(new Set(ids).size === ids.length, '条目 ID 不重复', `${new Set(ids).size}/${ids.length}`);
  check(ids.every((id) => !/^item-\d+-\d+$/.test(String(id))), '条目 ID 不再是「位置式」写法', ids.slice(0, 3).join(', '));

  // Full editor: rewrite the first bullet of the first entry that has one.
  const work = sections.find((section) => ['work_experience', 'projects', 'internship'].includes(section.type) && (section.content?.items ?? []).some((item) => (item.highlights ?? []).length > 0));
  if (!work) {
    check(false, '找到一段可编辑的职责描述');
    return;
  }
  const item = work.content.items.find((row) => (row.highlights ?? []).length > 0);
  const originalLine = item.highlights[0];
  const editorLine = `${originalLine}（完整编辑器改）`;
  const nextSections = sections.map((section) => {
    if (section.id !== work.id) return section;
    return {
      ...section,
      content: {
        ...section.content,
        items: section.content.items.map((row) =>
          row.id === item.id ? { ...row, highlights: [editorLine, ...row.highlights.slice(1)] } : row,
        ),
      },
    };
  });

  const saved = await json(`/api/resume/${resumeId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sections: nextSections }),
  });
  check(saved.status === 200, '完整编辑器保存章节', String(saved.status));

  const afterSave = await json(`/api/career/drafts/${draftId}`);
  const afterBody = afterSave.body?.draft ?? afterSave.body ?? {};
  const editsAfterSave = Object.values(afterBody.overrides?.edits ?? {});
  check(
    editsAfterSave.some((text) => String(text).includes('完整编辑器改')),
    '完整编辑器的改动记进了稿件的逐句修改',
    JSON.stringify(editsAfterSave.slice(0, 2)),
  );

  // Per-sentence editor: rewrite a different sentence, then rebuild.
  const picks = afterBody.picks ?? [];
  const editedFact = Object.entries(afterBody.overrides?.edits ?? {}).find(([, text]) => String(text).includes('完整编辑器改'))?.[0];
  // A bullet that is actually rendered in the sections: editing the name or the
  // email goes through the field path, not through the item text.
  const renderedBullets = (work.content.items.find((row) => row.id === item.id)?.highlights ?? []).slice(1);
  const other = picks.find((pick) => pick.factId !== editedFact && String(pick.text) === String(renderedBullets[0] ?? ''));
  check(Boolean(other), '还有另一句可以逐段修改');

  const revised = await json(`/api/career/drafts/${draftId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ edits: { [other.factId]: `${other.text}（逐段改）` } }),
  });
  check(revised.status === 200, '逐段修改保存', String(revised.status));

  const finalDraft = await json(`/api/career/drafts/${draftId}`);
  const finalBody = finalDraft.body?.draft ?? finalDraft.body ?? {};
  const edits = finalBody.overrides?.edits ?? {};
  check(
    Object.values(edits).some((text) => String(text).includes('完整编辑器改')),
    '逐段修改之后，完整编辑器的改动仍在',
    JSON.stringify(Object.values(edits).slice(0, 3)),
  );
  check(
    Object.values(edits).some((text) => String(text).includes('逐段改')),
    '逐段修改本身也在',
  );

  const finalResume = await json(`/api/resume/${finalBody.resumeId ?? resumeId}`);
  const flat = JSON.stringify(finalResume.body?.sections ?? []);
  check(flat.includes('完整编辑器改'), '重建后的章节里仍是被改过的句子');
  check(flat.includes('逐段改'), '重建后的章节里也有逐段改的句子');

  // Finalise: the frozen content must carry the JD, the sources and the theme.
  const finalised = await json(`/api/career/drafts/${draftId}/final`, { method: 'POST' });
  check(finalised.status === 200 || finalised.status === 201, '定稿成功', JSON.stringify(finalised.body).slice(0, 160));
  const finalId = finalised.body?.final?.id;
  if (finalId) {
    const detail = await json(`/api/career/finals/${finalId}`);
    const content = detail.body?.final?.content ?? {};
    check(typeof content.fingerprint === 'string' && content.fingerprint.length === 40, '定稿带内容指纹');
    check(Boolean(content.theme && Object.keys(content.theme).length > 0), '定稿记下实际版式', JSON.stringify(content.theme).slice(0, 120));
    check(Array.isArray(detail.body?.final?.sources) && detail.body.final.sources.length > 0, '定稿记住每段来源', String(detail.body?.final?.sources?.length));
    check(typeof detail.body?.final?.jd === 'string' && detail.body.final.jd.length > 0, '定稿记住当时的 JD');
  }
}

main()
  .catch((error) => {
    failures += 1;
    console.error(error);
  })
  .finally(() => {
    console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
    process.exit(failures === 0 ? 0 : 1);
  });
