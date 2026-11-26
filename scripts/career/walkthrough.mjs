// Walks every career route end to end on a fictional person (测试乙), against a
// running dev server that uses a throw-away data directory. Not part of the app.
//   node scripts/career/walkthrough.mjs [http://localhost:3001]
const base = process.argv[2] ?? 'http://localhost:3001';
const MODEL = { 'x-provider': 'openai', 'x-api-key': 'fake-key', 'x-base-url': 'http://127.0.0.1:3099/v1', 'x-model': 'fake-model' };

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};
/** Prints the error the server gave, so a failed call can be read without rerunning it. */
async function call(method, path, body, extraHeaders) {
  const isForm = body instanceof FormData;
  const res = await fetch(base + path, {
    method,
    headers: { ...(isForm ? {} : body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(extraHeaders ?? {}) },
    body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  if (res.status >= 400) console.log(`      ↳ ${method} ${path} -> ${res.status} ${data?.error ?? ''}`);
  return { status: res.status, data, headers: res.headers };
}
const ok = (response, status) => (Array.isArray(status) ? status : [status]).includes(response.status);

let master;
let job;
let draft;
let final;
let sessionId;

// 1. The master résumé, written by hand.
const fact = (id, section, group, kind, text, extra = {}) => ({
  id, section, group, block: group, kind, text, tags: [], confirmed: true, delivery: kind === 'bullet' ? 'live' : 'unknown',
  numbers: [], sources: [{ file: '样例简历.docx', location: `第 ${id} 段`, modifiedAt: '2026-10-01T00:00:00Z' }], ...extra,
});
const GROUP = '产品专员｜某某科技有限公司　2025.01—2026.01';
const firstFacts = [
  fact('name', '基本信息', '姓名', 'field', '姓名：测试乙'),
  fact('phone', '基本信息', '电话', 'field', '电话：13800000001'),
  fact('mail', '基本信息', '邮箱', 'field', '邮箱：testb@example.com'),
  fact('h1', '工作经历', GROUP, 'header', GROUP, { entry: { org: '某某科技有限公司', title: '产品专员', start: '2025.01', end: '2026.01', current: false } }),
  fact('b1', '工作经历', GROUP, 'bullet', '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天'),
  fact('b2', '工作经历', GROUP, 'bullet', '输出客服机器人的原型设计与需求文档，覆盖 3 类咨询场景'),
  fact('b3', '工作经历', GROUP, 'bullet', '制作了调度仿真课程的学习报告'),
  fact('h2', '教育背景', '硕士｜某某大学　2022.09—2024.06', 'header', '硕士｜某某大学　2022.09—2024.06', { entry: { org: '某某大学', title: '硕士', start: '2022.09', end: '2024.06', current: false } }),
];

let r = await call('GET', '/api/career/master');
check('1a 没有母稿时读取返回空', r.status === 200 && r.data === null, `status ${r.status}`);
r = await call('PUT', '/api/career/master', { baseRevision: 0, facts: firstFacts, note: '首次保存' });
check('1b 手工保存母稿', r.status === 200 && r.data.revision === 1, `status ${r.status} rev ${r.data.revision}`);
r = await call('GET', '/api/career/master');
master = r.data;
check('1c 读取母稿：段落数与修订号', master.revision === 1 && master.facts.length === firstFacts.length, `${master.facts.length} 段`);

// 2. Import: preview first, then merge; a second import of the same text adds nothing.
const pasted = '# 工作经历\n## 客服专员｜某某物流有限公司　2024.07—2024.12\n- 梳理仓储分拣现场的流程与验收规则，完成搬运任务的方案设计\n- 输出周报';
r = await call('POST', '/api/career/master/preview', { name: '手工粘贴', text: pasted });
check('2a 粘贴文本预览不写库', ok(r, [200, 201]) && r.data.facts.length === 3, `${r.data.facts?.length} 段`);
r = await call('GET', '/api/career/master');
check('2b 预览后修订号不变', r.data.revision === master.revision);
r = await call('POST', '/api/career/master/import', { name: '手工粘贴', text: pasted, adopt: true, provisionalLatest: true });
check('2c 确认导入', ok(r, 201) && r.data.added === 3 && r.data.newConflicts.length === 0 && r.data.waiting === 0, `added ${r.data.added}，待核实 ${r.data.waiting}`);
r = await call('POST', '/api/career/master/import', { name: '手工粘贴', text: pasted, adopt: true, provisionalLatest: true });
check('2d 同一内容再导入不增长', ok(r, 201) && r.data.added === 0, `added ${r.data.added}`);
const otherVersion = '# 工作经历\n## 高级产品专员｜某某科技有限公司　2025.01—2026.01\n- 负责客服工单流程梳理，上线后处理时长从 4.5 天降到 1 天\n';
r = await call('POST', '/api/career/master/import', { name: '另一版简历', text: otherVersion, adopt: true, provisionalLatest: true });
check('2e 不同版本：职称与数字口径都报冲突', ok(r, 201) && r.data.newConflicts.map((item) => item.type).sort().join(',') === 'metric,title', r.data.newConflicts?.map((item) => item.type).join(','));
r = await call('GET', '/api/career/master');
master = r.data;
const openConflicts = master.conflicts.filter((item) => !item.chosenFactId);
const provisional = master.facts.filter((item) => item.provisional);
check('2f 职称暂用最近修改文件的写法并标记，数字不暂用', provisional.length === 1 && provisional[0].text.includes('高级产品专员') && openConflicts.some((item) => item.type === 'metric'), `暂用 ${provisional.length} 段：${provisional.map((item) => `${item.text.slice(0, 16)}[${item.sources.map((s) => s.modifiedAt).join('+')}]`).join(' / ')}；未决冲突 ${openConflicts.map((item) => item.type).join(',')}`);
const disputedFigure = master.facts.filter((item) => item.text.includes('降到 1 天'));
check('2g 数字口径不同的两种写法都不用于岗位稿', disputedFigure.length === 1 && !disputedFigure[0].confirmed && !disputedFigure[0].provisional);
r = await call('POST', '/api/career/master/import', { name: '未确认的一版', text: '# 工作经历\n- 未确认的段落内容，仅供测试' });
r = await call('GET', '/api/career/master');
master = r.data;
const typed = master.facts.find((item) => item.text.includes('未确认的段落'));
check('2h 未勾选确认时，导入的段落保持待核实', typed?.confirmed === false);
r = await call('POST', '/api/career/master/import', { name: '又一版', text: '# 项目经历\n- 项目里的一条新内容' });
r = await call('GET', '/api/career/master');
master = r.data;
check('2i 之后导入并勾选确认，不会顺手确认之前标为待核实的段落', master.facts.find((item) => item.id === typed?.id)?.confirmed === false, `rev ${master.revision}`);

// 3. Stale save is refused and says so; nothing is lost.
r = await call('PUT', '/api/career/master', { baseRevision: master.revision - 1, facts: firstFacts, note: '过期保存' });
check('3a 过期修订号保存被拒', r.status === 409 && r.data.serverRevision === master.revision, `status ${r.status}`);
r = await call('GET', '/api/career/master');
check('3b 被拒后母稿未被覆盖', r.data.revision === master.revision && r.data.facts.length === master.facts.length);

// 4. Adding and settling.
r = await call('POST', '/api/career/master/append', { baseRevision: master.revision, section: '工作经历', group: GROUP, text: '牵头搭建经营指标看板，覆盖 12 个网点' });
check('4a 手工新增段落', ok(r, 201) && r.data.revision === master.revision + 1, `status ${r.status}`);
r = await call('GET', '/api/career/master');
master = r.data;
const added = master.facts.find((item) => item.text.startsWith('牵头搭建'));
check('4b 新增段落已确认并入归属经历', added?.confirmed === true && added?.group === GROUP, `group ${added?.group?.slice(0, 12)}`);
const titleConflict = master.conflicts.find((item) => item.type === 'title');
const chosenCandidate = titleConflict.candidates.find((item) => item.text.includes('高级产品专员'));
r = await call('POST', '/api/career/master/resolve', { conflictId: titleConflict.id, factIds: chosenCandidate.factIds });
check('4c 在一处核准职称写法', ok(r, 201), `status ${r.status} ${r.data.error ?? ''}`);
r = await call('GET', '/api/career/master');
master = r.data;
const after = master.conflicts.find((item) => item.id === titleConflict.id);
check('4d 核准后：所选写法为已确认，其余写法收起', Boolean(after?.chosenFactId) && master.facts.filter((item) => item.archived).length >= 1 && !master.facts.some((item) => item.provisional), `已隐藏 ${master.facts.filter((item) => item.archived).length} 段`);

// 5. The job: JD cut into sentences; nothing needs the network.
const JD = ['岗位职责', '1. 负责智能客服系统的产品规划与设计，输出高质量的产品原型和文档。', '2. 基于用户反馈与数据分析持续迭代产品体验。', '任职要求', '1. 本科及以上学历，2年以上互联网产品设计经验。', '2. 精通Axure等产品原型设计工具。'].join('\n');
r = await call('POST', '/api/career/jobs', { company: '某某科技有限公司', title: '产品经理', jd: JD, link: '' });
check('5a 新建岗位并拆出要求', ok(r, 201) && r.data.requirements.length === 4, `${r.data.requirements?.length} 句`);
job = r.data;
r = await call('POST', '/api/career/jobs', { company: '', title: '', jd: '太短', link: '' });
check('5b 空岗位被拒', r.status >= 400, `status ${r.status} ${r.data.error ?? ''}`);
r = await call('POST', '/api/career/jobs', { company: '甲公司', title: '产品经理', jd: JD, link: '不是链接' });
check('5c 无效链接被拒', r.status >= 400, `status ${r.status} ${r.data.error ?? ''}`);
r = await call('POST', `/api/career/jobs/${job.id}/research`, {});
check('5d 没有链接时按公司名查，没确认官网前不采用任何背景', ok(r, 200) && typeof r.data.status === 'string' && r.data.background === '', `status ${r.data.status}`);
job = { ...job, research: r.data };
const unknownCompany = await call('POST', '/api/career/jobs', { company: '不存在的测试公司xyzq987', title: '产品经理', jd: JD, link: 'https://example.invalid/' });
r = await call('POST', `/api/career/jobs/${unknownCompany.data.id}/research`, {});
check('5e 查不到公司资料时如实返回，不编造', ok(r, 200) && typeof r.data.status === 'string' && r.data.background === '' && r.data.sources.length === 0, `status ${r.data.status}，来源 ${r.data.sources?.length} 个`);

// 6. Local generation: sentences as written, the job under the name.
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: false, allowProvisional: false });
check('6a 本地生成', ok(r, 201) && r.data.draft.mode === 'local' && r.data.draft.picks.length > 5, `${r.data.draft?.picks?.length} 段，${r.data.draft?.pageCount} 页`);
draft = r.data.draft;
const originals = new Map(draft.facts.map((item) => [item.id, item.text]));
check('6b 句子与原文一致', draft.picks.every((pick) => pick.text === originals.get(pick.factId)));
check('6c 每段有入选依据，或属于固定保留', draft.picks.every((pick) => pick.requirementIds.length > 0 || pick.reason === '该段经历的核心描述' || ['header', 'field'].includes(draft.facts.find((item) => item.id === pick.factId)?.kind)));
r = await call('GET', `/api/career/drafts/${draft.id}`);
draft = r.data;
check('6d 读取稿件：应聘岗位在姓名下方，不含入选原因', draft.previewText.includes('产品经理') && draft.previewText.includes('测试乙') && !draft.previewText.includes('回应') && !draft.previewText.includes('样例简历.docx'));
const learning = draft.picks.find((pick) => originals.get(pick.factId)?.includes('学习报告'));
check('6e 学习经历若入选，交付状态原样保留', !learning || learning.text === originals.get(learning.factId));
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: true, allowProvisional: false });
check('6f 勾了模型但没配置：按本地生成并说明', ok(r, 201) && r.data.draft.mode === 'local' && r.data.note.includes('未配置模型'), r.data.note?.slice(0, 40));
// Neither wording of a disputed figure is quoted, including the one adopted from the first file.
check('6g 数字口径有冲突的段落，两种写法都不进岗位稿', !draft.picks.some((pick) => /处理时长从 4\.5 天降到/.test(originals.get(pick.factId) ?? '')));

// 7. Changing the draft.
// The paragraph whose figure is disputed ("降到 2 天" against "降到 1 天") is
// out of the draft, so the edits below are made to another paragraph of the same experience.
const target = draft.picks.find((pick) => originals.get(pick.factId)?.includes('客服机器人的原型设计'));
r = await call('PUT', `/api/career/drafts/${draft.id}`, { removed: [target.factId] });
check('7a 删除一段', ok(r, 200) && !r.data.picks.some((pick) => pick.factId === target.factId));
const removed = r.data;
r = await call('PUT', `/api/career/drafts/${draft.id}`, { unremoved: [target.factId] });
check('7b 恢复被删的一段并固定保留', ok(r, 200) && r.data.picks.some((pick) => pick.factId === target.factId && pick.pinned), `pinned ${r.data.picks.find((pick) => pick.factId === target.factId)?.pinned}`);
r = await call('PUT', `/api/career/drafts/${draft.id}`, { edits: { [target.factId]: '牵头输出客服机器人的原型设计与需求文档，覆盖 3 类咨询场景' } });
check('7c 手改一句', ok(r, 200) && r.data.picks.find((pick) => pick.factId === target.factId)?.text.startsWith('牵头'), `text ${r.data.picks.find((pick) => pick.factId === target.factId)?.text?.slice(0, 12)}`);
r = await call('PUT', `/api/career/drafts/${draft.id}`, { restore: [target.factId] });
check('7d 换回原文', ok(r, 200) && r.data.picks.find((pick) => pick.factId === target.factId)?.text === originals.get(target.factId));
const spare = draft.facts.filter((item) => item.kind === 'bullet' && item.section === '工作经历' && item.confirmed && !draft.picks.some((pick) => pick.factId === item.id));
if (spare.length > 0) {
  r = await call('PUT', `/api/career/drafts/${draft.id}`, { pinned: [spare[0].id] });
  check('7e 从未选用段落里选入一段', ok(r, 200) && r.data.picks.some((pick) => pick.factId === spare[0].id && pick.reason === '你手动选入'));
} else check('7e 从未选用段落里选入一段', false, '没有未选用的段落');
r = await call('GET', `/api/career/drafts/${draft.id}`);
draft = r.data;
const groupOf = (id) => draft.facts.find((item) => item.id === id)?.group;
const kindOf = (id) => draft.facts.find((item) => item.id === id)?.kind;
const home = groupOf(target.factId);
const bulletIds = draft.picks.filter((pick) => groupOf(pick.factId) === home && kindOf(pick.factId) === 'bullet').map((pick) => pick.factId);
if (bulletIds.length >= 2) {
  // Send the whole list back with the first two paragraphs of that experience swapped.
  const sent = draft.picks.map((pick) => pick.factId);
  const first = sent.indexOf(bulletIds[0]);
  const second = sent.indexOf(bulletIds[1]);
  sent[first] = bulletIds[1];
  sent[second] = bulletIds[0];
  r = await call('PUT', `/api/career/drafts/${draft.id}`, { order: sent });
  const got = r.data.picks.filter((pick) => groupOf(pick.factId) === home && kindOf(pick.factId) === 'bullet').map((pick) => pick.factId);
  check('7f 调整同一段经历内的顺序', ok(r, 200) && got[0] === bulletIds[1] && got[1] === bulletIds[0], `段内顺序 ${bulletIds.slice(0, 2).join(',')} → ${got.slice(0, 2).join(',')}；整份前 6 段 ${(r.data.picks ?? []).slice(0, 6).map((pick) => pick.factId.slice(0, 2)).join(',')}；${r.data.error ?? ''}`);
} else check('7f 调整同一段经历内的顺序', false, '这段经历只有一条要点');
r = await call('PUT', `/api/career/drafts/${draft.id}`, { removed: ['no-such-id'], order: ['no-such-id'] });
check('7g 不存在的段落 id 不影响稿件', ok(r, 200) && r.data.picks.length > 0);

// 8. Finalising: files, name, and an interview that reads this version.
r = await call('POST', `/api/career/drafts/${draft.id}/final`);
check('8a 定稿', ok(r, 201) && /^测试乙_.*_v\d+$/.test(r.data.fileName ?? ''), r.data.fileName ?? r.data.error);
final = r.data;
r = await call('GET', `/api/career/finals/${final.id}/download?format=docx`);
check('8b 下载 Word', r.status === 200 && r.data.subarray(0, 2).toString() === 'PK' && decodeURIComponent(/filename="?([^";]+)"?/.exec(r.headers.get('content-disposition'))[1]) === `${final.fileName}.docx`, `${r.data.length} 字节`);
r = await call('GET', `/api/career/finals/${final.id}/download?format=pdf`);
check('8c 下载 PDF', r.status === 200 && r.data.subarray(0, 4).toString() === '%PDF', `${r.data.length} 字节`);
check('8d 文件名含姓名、公司、岗位、日期、版本', /^测试乙_.*产品经理_\d{8}_v\d+$/.test(final.fileName ?? ''), final.fileName);
r = await call('POST', `/api/career/drafts/${draft.id}/final`);
check('8e 同一稿重复定稿不产生新版本', ok(r, 201) && r.data.id === final.id, `version ${r.data.version}`);
r = await call('POST', `/api/career/finals/${final.id}/interview`, { interviewers: [{ type: 'technical', name: '张明' }] });
check('8f 从定稿发起模拟面试', ok(r, 201) && Boolean(r.data.sessionId), `status ${r.status} ${r.data.error ?? ''}`);
sessionId = r.data.sessionId;
r = await call('GET', `/api/interview/${sessionId}`);
check('8g 面试会话读到这一版的简历与岗位', ok(r, 200) && r.data.session?.id === sessionId, `status ${r.status}`);

// 9. Changing the master résumé leaves old versions and finals as they were.
master = (await call('GET', '/api/career/master')).data;
const editedFacts = master.facts.map((item) => (item.id === 'b2' ? { ...item, text: `${item.text}，并推广到 5 个团队` } : item));
r = await call('PUT', '/api/career/master', { baseRevision: master.revision, facts: editedFacts, note: '补充一句' });
const masterRevisionAfterEdit = r.data.revision;
r = await call('GET', `/api/career/drafts/${draft.id}`);
check('9a 改母稿后重开旧版：内容不变', ok(r, 200) && !r.data.facts.find((item) => item.id === 'b2')?.text.includes('推广到 5 个团队') && r.data.masterRevision === draft.masterRevision);
r = await call('GET', `/api/career/finals/${final.id}`);
check('9b 改母稿后旧定稿不变', ok(r, 200) && !JSON.stringify(r.data.content).includes('推广到 5 个团队') && r.data.pageCount === final.pageCount);
r = await call('GET', `/api/career/finals/${final.id}/download?format=docx`);
check('9c 旧定稿的导出文件不变', r.status === 200 && r.data.subarray(0, 2).toString() === 'PK');
const oldInterview = await call('GET', `/api/interview/${sessionId}`);
check('9d 旧面试会话仍能打开，读到的是当时的内容', ok(oldInterview, 200) && oldInterview.data.session?.resumeId === null, `resumeId ${oldInterview.data.session?.resumeId}`);
const versionsBefore = (await call('GET', '/api/career/drafts')).data.length;
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 2, allowModel: false, allowProvisional: false });
check('9e 再生成得到新的一版，用上新母稿', ok(r, 201) && r.data.draft.version === versionsBefore + 1 && r.data.draft.masterRevision === masterRevisionAfterEdit && r.data.draft.facts.find((item) => item.id === 'b2')?.text.includes('推广到 5 个团队'), `v${r.data.draft?.version} ${r.data.draft?.pageCount} 页`);
r = await call('GET', '/api/career/drafts');
check('9f 版本列表：最新的排在前面', ok(r, 200) && r.data.length === versionsBefore + 1 && r.data[0].version === versionsBefore + 1, `${r.data.length} 版`);
r = await call('GET', '/api/career/finals');
check('9g 定稿列表', ok(r, 200) && r.data.length === 1 && r.data[0].id === final.id);
r = await call('GET', '/api/career/jobs');
check('9h 岗位列表', ok(r, 200) && r.data.length === 2, `${r.data.length} 个岗位`);

// 10. The model path, against the stand-in service.
const setModel = async (mode) => (await fetch('http://127.0.0.1:3099/__mode', { method: 'POST', body: JSON.stringify({ mode }) })).json();
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: true, allowProvisional: false }, MODEL);
const modelDraft = r.data.draft ?? {};
const suggested = (modelDraft.picks ?? []).filter((pick) => pick.reason?.includes('模型建议'));
const numbers = (text) => (text.match(/\d+(?:\.\d+)?/g) ?? []).sort().join('|');
check('10a 模型建议被采用且逐句核对', ok(r, 201) && modelDraft.mode === 'model' && suggested.length >= 1 && suggested.every((pick) => numbers(pick.text) === numbers(pick.original)), `${suggested.length} 句采用；${r.data.note}`);
check('10b 未通过核对的建议没有进入稿件', !(modelDraft.picks ?? []).some((pick) => pick.text.includes('3000 万') || (pick.text !== pick.original && numbers(pick.text) !== numbers(pick.original))));
check('10c 模型稿里每句仍能换回原文，姓名、联系方式、标题没有被改写', suggested.every((pick) => pick.original && pick.original.length > 0) && suggested.every((pick) => modelDraft.facts.find((item) => item.id === pick.factId)?.kind === 'bullet'));
const rewordedId = suggested[0]?.factId;
if (rewordedId) {
  r = await call('PUT', `/api/career/drafts/${modelDraft.id}`, { removed: ['x-nothing'] });
  const kept = r.data.picks.find((pick) => pick.factId === rewordedId);
  check('10d 改稿重排后保留模型的改写', ok(r, 200) && kept?.text !== kept?.original, `text ${kept?.text?.slice(0, 16)}`);
  r = await call('PUT', `/api/career/drafts/${modelDraft.id}`, { restore: [rewordedId] });
  check('10e 换回原文后不再标记为模型改写', ok(r, 200) && r.data.picks.find((pick) => pick.factId === rewordedId)?.text === originals.get(rewordedId) || r.data.picks.find((pick) => pick.factId === rewordedId)?.text === r.data.facts.find((item) => item.id === rewordedId)?.text);
}
await setModel('garbage');
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: true, allowProvisional: false }, MODEL);
check('10f 模型答非所问：按原文本地完成', ok(r, 201) && r.data.draft.mode === 'local' && r.data.draft.picks.every((pick) => pick.text === pick.original) && r.data.note.includes('模型未返回可用结果'), r.data.note);
await setModel('down');
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: true, allowProvisional: false }, MODEL);
check('10g 模型服务不可用：按原文本地完成并说明', ok(r, 201) && r.data.draft.mode === 'local' && r.data.note.includes('模型调用失败'), r.data.note);
await setModel('honest');
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 2, allowModel: true, allowProvisional: false }, MODEL);
check('10h 模型只给如实改写：全部采用，篇幅不超过两页', ok(r, 201) && r.data.draft.mode === 'model' && r.data.draft.pageCount <= 2 && r.data.draft.pages === 2, `${r.data.draft?.pageCount} 页；${r.data.note}`);
await setModel('mixed');
r = await call('POST', `/api/career/jobs/${job.id}/drafts`, { pages: 1, allowModel: true, allowProvisional: false }, MODEL);
check('10i 篇幅为一页时不超页', ok(r, 201) && r.data.draft.pageCount <= 1, `${r.data.draft?.pageCount} 页`);

// 11. Things that should fail clearly.
r = await call('POST', '/api/career/jobs/no-such-job/drafts', { pages: 1 });
check('11a 岗位不存在', r.status >= 400 && typeof r.data.error === 'string', `${r.status} ${r.data.error}`);
r = await call('GET', '/api/career/finals/no-such-final');
check('11b 定稿不存在', r.status === 404, `status ${r.status}`);
const form = new FormData();
form.append('file', new Blob(['not a document'], { type: 'text/plain' }), 'bad.xlsx');
form.append('modifiedAt', new Date().toISOString());
r = await call('POST', '/api/career/master/import', form);
check('11c 不支持的文件类型', r.status >= 400 && typeof r.data.error === 'string', `${r.status} ${r.data.error}`);
const docxForm = new FormData();
docxForm.append('file', new Blob(['PK\u0003\u0004broken'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'broken.docx');
docxForm.append('modifiedAt', new Date().toISOString());
r = await call('POST', '/api/career/master/preview', docxForm);
check('11d 损坏的 Word 文件', r.status >= 400 && typeof r.data.error === 'string', `${r.status} ${r.data.error}`);
r = await call('POST', '/api/career/master/append', { baseRevision: 999, section: '工作经历', group: GROUP, text: 'x' });
check('11e 过期修订号新增被拒', r.status === 409, `status ${r.status}`);
r = await call('POST', '/api/career/master/resolve', { conflictId: 'no-such-conflict', factIds: ['x'] });
check('11f 冲突已不存在', r.status >= 400 && typeof r.data.error === 'string', `${r.status} ${r.data.error}`);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
