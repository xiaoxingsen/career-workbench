#!/usr/bin/env node
/**
 * The save token, end to end on a real server.
 *
 * The fifth-round report found three things a user would call lies:
 *   1. a 500 was shown as 已自动保存 (the toolbar only looked at isDirty),
 *   2. two full-editor windows inside the same second both returned 200 and one
 *      change was gone,
 *   3. a stale request returned 500 yet still changed the title and the theme.
 *
 * The token is now the draft's integer `revision`: the server owns it, both
 * editors read and send it, and a mismatch writes nothing at all.
 *
 *   node scripts/career/acceptance/ticket01b-save-token.mjs --base http://127.0.0.1:30630
 */
const flag = process.argv.indexOf('--base');
const base = flag >= 0 ? process.argv[flag + 1] : (process.env.BASE_URL ?? 'http://127.0.0.1:30630');
let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

async function call(path, init) {
  const response = await fetch(`${base}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, text };
}
const json = (path, init) =>
  call(path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });

const MASTER = `姓名：合成顾言
邮箱：old@example.invalid
电话：13100000001
住址：示例市示例区
求职意向：产品经理

个人简介：八年产品工作，做过数据平台与客服系统。

工作经历
合成数据科技有限公司｜产品经理｜2021.03-2024.08
负责数据仓库的分层建模与指标口径统一，支撑 12 张核心报表。
主导客服工单系统改版，缺陷率下降 30%。

项目经历
指标平台｜负责人｜2022.01-2023.06
把 40 个分散口径收敛成一套指标字典。
`;
const JD = `岗位职责
1. 负责数据平台的产品规划与迭代。
任职要求
1. 至少五年产品经验。
2. 熟悉 SQL 与数据分析。
`;

// 1. a clean master, a job and a draft
const imported = await call('/api/career/master/import', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: '合成母稿.md', text: MASTER, adopt: true }),
});
check('imported the synthetic master', imported.status === 201, `${imported.status}`);

const job = await json('/api/career/jobs', {
  method: 'POST',
  body: JSON.stringify({
    company: '合成数据科技有限公司',
    title: '产品经理',
    jd: JD,
    requirements: [],
    research: { status: 'skipped' },
  }),
});
check('created a job', job.status === 201 || job.status === 200, `${job.status}`);
const jobId = job.body?.job?.id ?? job.body?.id;

const made = await json(`/api/career/jobs/${jobId}/drafts`, {
  method: 'POST',
  body: JSON.stringify({ pages: 0, allowModel: false, allowProvisional: true }),
});
check('generated a draft', made.status === 201, `${made.status}`);
const draftId = made.body?.draft?.id ?? made.body?.id;

// 2. both editors must be handed the same token
const draft = (await call(`/api/career/drafts/${draftId}`)).body;
const resume = (await call(`/api/resume/${draft.resumeId}`)).body;
check('the draft carries an integer revision', Number.isInteger(draft.revision), String(draft.revision));
check('the full editor is handed the same revision', resume.revision === draft.revision, `${resume.revision} vs ${draft.revision}`);

const token = draft.revision;

// 3. two full-editor windows, one token, the same instant
const put = (patch) =>
  json(`/api/resume/${draft.resumeId}`, {
    method: 'PUT',
    body: JSON.stringify({
      title: patch.title,
      template: resume.template,
      themeConfig: patch.themeConfig ?? resume.themeConfig,
      expectedRevision: token,
      sections: patch.sections,
    }),
  });
const sectionsWith = (email) =>
  (resume.sections ?? []).map((section) => {
    if (section.type !== 'personal_info') return section;
    const content = { ...(section.content ?? {}) };
    if (typeof content.email === 'string') content.email = `邮箱：${email}`;
    return { ...section, content };
  });

const [a, b] = await Promise.all([
  put({ title: '甲窗口', sections: sectionsWith('a@example.invalid') }),
  put({ title: '乙窗口', sections: sectionsWith('b@example.invalid') }),
]);
const statuses = [a.status, b.status].sort();
check('exactly one full-editor save wins', statuses[0] === 200 && statuses[1] === 409, statuses.join('/'));
const loser = [a, b].find((r) => r.status === 409);
check('the refused save gets the revision to reload', Number.isInteger(loser?.body?.serverRevision), String(loser?.body?.serverRevision));

const afterRace = (await call(`/api/resume/${draft.resumeId}`)).body;
const raceText = JSON.stringify(afterRace.sections);
const winnerEmail = a.status === 200 ? 'a@example.invalid' : 'b@example.invalid';
const loserEmail = a.status === 200 ? 'b@example.invalid' : 'a@example.invalid';
check('the stored résumé has the winner only', raceText.includes(winnerEmail) && !raceText.includes(loserEmail), winnerEmail);

// 4. a stale request must write nothing at all, including the title and theme
const current = (await call(`/api/resume/${draft.resumeId}`)).body;
const stale = await json(`/api/resume/${draft.resumeId}`, {
  method: 'PUT',
  body: JSON.stringify({
    title: '过期标题',
    template: current.template,
    themeConfig: { ...(current.themeConfig ?? {}), themeColor: '#761890' },
    expectedRevision: token,
    sections: sectionsWith('stale@example.invalid'),
  }),
});
check('a stale full-editor save is refused with 409', stale.status === 409, `${stale.status}`);
const untouched = (await call(`/api/resume/${draft.resumeId}`)).body;
check('the refused save did not change the title', untouched.title !== '过期标题', untouched.title);
check('the refused save did not change the theme', JSON.stringify(untouched.themeConfig ?? {}).indexOf('#761890') < 0);
check('the refused save did not change the contact detail', JSON.stringify(untouched.sections).includes('stale@example.invalid') === false);

// 5. the same content finalised twice is the same final, not v1/v2
const first = await json(`/api/career/drafts/${draftId}/final`, { method: 'POST', body: '{}' });
check('first finalise succeeds', first.status === 201 || first.status === 200, `${first.status}`);
const again = await json(`/api/career/drafts/${draftId}/final`, { method: 'POST', body: '{}' });
const firstId = first.body?.id;
const againId = again.body?.id;
check('finalising unchanged content returns the same final', firstId && againId === firstId, `${firstId} vs ${againId}`);
check('and it did not burn a version', first.body?.version === again.body?.version, `${first.body?.version} vs ${again.body?.version}`);

// 6. a real change does make a new version
const changed = await json(`/api/career/drafts/${draftId}`, {
  method: 'PUT',
  body: JSON.stringify({
    added: [{ id: 'manual-token-probe', section: '工作经历', group: '合成数据科技有限公司', text: '把指标口径的变更流程写成检查清单。' }],
    expectedRevision: (await call(`/api/career/drafts/${draftId}`)).body.revision,
  }),
});
check('a sentence can be added', changed.status === 200, `${changed.status}`);
const second = await json(`/api/career/drafts/${draftId}/final`, { method: 'POST', body: '{}' });
check('changed content becomes a new version', second.body?.id !== firstId && second.body?.version === (first.body?.version ?? 0) + 1, `${second.body?.version}`);

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
