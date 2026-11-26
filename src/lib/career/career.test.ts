import { describe, expect, it, vi } from 'vitest';
import { tailor } from './engine';
import { splitRequirements } from './jd';
import { adoptBaseline, canonicalize, eligibleFacts, mergeFacts, reopenDisputed } from './master';
import { parseRewrites, rewriteIsHonest } from './model';
import { parseSearchResults, researchCompany } from './research';
import { buildSections, plainText } from './render';
import { finalizeFacts, linesFromText, structureLines } from './structure';
import { detectDelivery, extractNumbers } from './text';
import type { DocLine } from './doc-lines';
import { APPROVED_NOTE, type Fact, type Requirement } from './types';

/**
 * Career workbench rules, checked on a fictional person (测试甲). None of the
 * material here comes from a real résumé.
 */

const CUSTOMER_SERVICE_JD = [
  '职责描述',
  '1. 负责智能客服系统的产品规划与设计，输出高质量的产品原型和文档。',
  '2. 基于用户反馈与数据分析持续迭代产品体验。',
  '任职要求',
  '1. 本科及以上学历，2年以上互联网产品设计经验。',
  '2. 精通Axure等产品原型设计工具。',
  '简历投递至：zhaopin@example.com',
].join('\n');

const WAREHOUSE_ROBOT_JD = [
  '职责描述',
  '1. 负责搬运机器人的需求收集与定义，结合工业场景输出需求文档与交互原型。',
  '2. 跟踪产品交付后的现场运行数据与用户反馈。',
  '任职要求',
  '1. 熟悉仓储物流场景，了解机器人软硬件基本架构。',
].join('\n');

function linesOf(rows: [text: string, hints?: Partial<DocLine>][]): DocLine[] {
  return rows.map(([text, hints], index) => ({ text, location: `第 ${index + 1} 段`, ...hints }));
}

/** One short résumé: contact details, one job, one degree. */
function sampleLines(orgTitle: string, period: string): DocLine[] {
  return linesOf([
    ['测试甲'],
    ['电话：13800000000　邮箱：testa@example.com'],
    ['工作经历', { bold: true }],
    [`${orgTitle}｜某某科技有限公司　${period}`, { bold: true }],
    ['负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天', { listItem: true }],
    ['输出客服机器人的原型设计与需求文档', { listItem: true }],
    ['教育背景', { bold: true }],
    ['硕士｜某某大学　2022.09—2024.06', { bold: true }],
  ]);
}

const read = (rows: DocLine[], file: string) => finalizeFacts(structureLines(rows, file).facts);

function fact(id: string, section: string, group: string, kind: Fact['kind'], text: string, extra: Partial<Fact> = {}): Fact {
  return {
    id, section, group, kind, text, block: group, tags: [], confirmed: true, delivery: detectDelivery(text),
    numbers: kind === 'bullet' ? extractNumbers(text) : [], sources: [{ file: '样例.docx', location: `第 ${id} 段` }], ...extra,
  };
}

/** Two experiences whose relevance to a job is unambiguous, under their headings. */
function sampleFacts(): Fact[] {
  return [
    fact('name', '基本信息', '姓名', 'field', '姓名：测试甲'),
    fact('phone', '基本信息', '电话', 'field', '电话：13800000000'),
    fact('mail', '基本信息', '邮箱', 'field', '邮箱：testa@example.com'),
    fact('home', '基本信息', '住址', 'field', '住址：测试市'),
    fact('h1', '工作经历', '客服专员｜某某科技有限公司　2025.01—2026.01', 'header', '客服专员｜某某科技有限公司　2025.01—2026.01', {
      delivery: 'unknown', numbers: [], entry: { org: '某某科技有限公司', title: '客服专员', start: '2025.01', end: '2026.01', current: false },
    }),
    fact('b1', '工作经历', '客服专员｜某某科技有限公司　2025.01—2026.01', 'bullet', '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天'),
    fact('h2', '实习经历', '现场支持（实习）｜某某物流有限公司　2024.07—2024.12', 'header', '现场支持（实习）｜某某物流有限公司　2024.07—2024.12', {
      delivery: 'unknown', numbers: [], entry: { org: '某某物流有限公司', title: '现场支持（实习）', start: '2024.07', end: '2024.12', current: false },
    }),
    fact('b2', '实习经历', '现场支持（实习）｜某某物流有限公司　2024.07—2024.12', 'bullet', '梳理仓储分拣现场的流程与验收规则，完成搬运任务的方案设计'),
    fact('b3', '实习经历', '现场支持（实习）｜某某物流有限公司　2024.07—2024.12', 'bullet', '制作了设备调度仿真课程的学习报告'),
    fact('h3', '教育背景', '硕士｜某某大学　2022.09—2024.06', 'header', '硕士｜某某大学　2022.09—2024.06', {
      delivery: 'unknown', numbers: [], entry: { org: '某某大学', title: '硕士', start: '2022.09', end: '2024.06', current: false },
    }),
  ];
}

const ids = (facts: Fact[], picks: { factId: string }[]) => picks.map((pick) => facts.find((item) => item.id === pick.factId) ?? null);

describe('reading a résumé into paragraphs', () => {
  it('gives every paragraph a section, an experience and a kind', () => {
    const facts = read(sampleLines('产品专员', '2024.07—2025.06'), '样例.docx');
    expect(facts.find((item) => item.group === '姓名')?.text).toBe('姓名：测试甲');
    expect(facts.find((item) => item.group === '邮箱')?.text).toBe('邮箱：testa@example.com');
    const heading = facts.find((item) => item.kind === 'header' && item.section === '工作经历');
    expect(heading?.entry).toMatchObject({ org: '某某科技有限公司', title: '产品专员', start: '2024.07', end: '2025.06' });
    const bullets = facts.filter((item) => item.kind === 'bullet' && item.section === '工作经历');
    expect(bullets).toHaveLength(2);
    expect(bullets[0].delivery).toBe('live');
    expect(bullets[1].delivery).toBe('prototype');
    expect(bullets[0].numbers).toEqual(['4.5天', '2天']);
  });

  it('reads pasted text with # headings and list markers', () => {
    const text = '# 个人简介\n- 五年产品经验\n## 项目经历\n- 撰写需求文档';
    const facts = finalizeFacts(structureLines(linesFromText(text, '手工粘贴'), '手工粘贴').facts);
    expect(facts.map((item) => item.section)).toEqual(['个人简介', '项目经历']);
    expect(facts[1].text).toBe('撰写需求文档');
    // Nothing the user typed is "confirmed from a file".
    expect(adoptBaseline(facts, []).confirmed).toBe(0);
    // Unless the user said so for that import: then it is confirmed, as typed.
    expect(adoptBaseline(facts, [], false, true).confirmed).toBe(2);
  });
});

describe('merging files into one master résumé', () => {
  it('does not grow a second copy when the same résumé is imported again', () => {
    const first = read(sampleLines('产品专员', '2024.07—2025.06'), '样例.docx');
    const again = read(sampleLines('产品专员', '2024.07—2025.06'), '样例.docx');
    const merged = mergeFacts(first, again);
    expect(merged).toHaveLength(first.length);
  });

  it('keeps one experience with two sources for the Word and the PDF version', () => {
    const docx = read(sampleLines('产品专员', '2024.07—2025.06'), '样例.docx');
    const pdf = read(sampleLines('产品专员', '2024.07—2025.06'), '样例.pdf');
    const merged = mergeFacts(docx, pdf);
    expect(merged).toHaveLength(docx.length);
    const bullet = merged.find((item) => item.kind === 'bullet' && item.section === '工作经历');
    expect(bullet?.sources.map((source) => source.file).sort()).toEqual(['样例.docx', '样例.pdf']);
  });

  it('reports differing titles and dates as one conflict per experience, instead of choosing', () => {
    const older = read(sampleLines('产品专员', '2024.07—2025.06'), '旧版.docx');
    const newer = read(sampleLines('产品经理', '2024.07—2025.08'), '新版.docx').map((item) => ({
      ...item, sources: item.sources.map((source) => ({ ...source, modifiedAt: '2026-11-01T00:00:00Z' })),
    }));
    const canonical = canonicalize(mergeFacts(older, newer));
    const conflict = canonical.conflicts.find((item) => item.type === 'title');
    expect(conflict?.candidates.map((candidate) => candidate.text)).toEqual([
      '产品专员｜某某科技有限公司 2024.07—2025.06',
      '产品经理｜某某科技有限公司 2024.07—2025.08',
    ]);
    // Both files describe one experience, not two.
    const jobs = new Set(canonical.facts.filter((item) => item.section === '工作经历').map((item) => item.group));
    expect(jobs.size).toBe(1);
    const adoption = adoptBaseline(canonical.facts, canonical.conflicts, true);
    // The two disputed headings are left for the user; everything else is confirmed as existing wording.
    expect(adoption.skipped).toBe(2);
    expect(adoption.provisional).toBeGreaterThan(0);
    // The provisional wording is the newest file's, and it is marked as waiting for review.
    const provisional = canonical.facts.filter((item) => item.provisional);
    expect(provisional.map((item) => item.text)).toEqual(['产品经理｜某某科技有限公司 2024.07—2025.08']);
    expect(provisional[0].confirmed).toBe(false);
  });

  it('never adopts a disputed figure provisionally', () => {
    const base = sampleLines('产品专员', '2024.07—2025.06');
    const other = base.map((line, index) => (index === 4 ? { ...line, text: '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 1 天' } : line));
    const a = read(base, '甲.docx');
    const b = read(other, '乙.docx').map((item) => ({ ...item, sources: item.sources.map((source) => ({ ...source, modifiedAt: '2026-11-01T00:00:00Z' })) }));
    const canonical = canonicalize(mergeFacts(a, b));
    const metric = canonical.conflicts.find((conflict) => conflict.type === 'metric');
    expect(metric?.candidates.map((candidate) => candidate.text)).toContain('负责客服工单流程梳理，上线后处理时长从 4.5 天降到 1 天');
    adoptBaseline(canonical.facts, canonical.conflicts, true);
    for (const id of metric?.candidates.flatMap((candidate) => candidate.factIds) ?? []) {
      const item = canonical.facts.find((factItem) => factItem.id === id);
      expect(item?.confirmed ?? false).toBe(false);
      expect(item?.provisional ?? false).toBe(false);
    }
  });

  it('keeps a figure conflict open when one wording was merely adopted earlier', () => {
    const base = sampleLines('产品专员', '2024.07—2025.06');
    const other = base.map((line, index) => (index === 4 ? { ...line, text: '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 1 天' } : line));
    const adopted = canonicalize(mergeFacts(read(base, '甲.docx'), read(base, '甲.pdf')));
    adoptBaseline(adopted.facts, adopted.conflicts, true, true);
    expect(adopted.facts.find((item) => item.kind === 'bullet' && item.section === '工作经历')?.confirmed).toBe(true);
    const later = canonicalize(mergeFacts(adopted.facts, read(other, '乙.docx')));
    const conflict = later.conflicts.find((item) => item.type === 'metric');
    expect(conflict).toBeDefined();
    expect(conflict?.chosenFactId).toBeUndefined();
    // Only the user's own choice settles it.
    const settled = later.facts.map((item) => (item.text.includes('降到 2 天') ? { ...item, note: APPROVED_NOTE } : item));
    const after = canonicalize(settled).conflicts.find((item) => item.type === 'metric');
    expect(after?.candidates.find((candidate) => candidate.factIds.includes(after.chosenFactId ?? ''))?.text).toContain('降到 2 天');
  });

  it('reopens a contact field that was adopted before a second wording turned up', () => {
    const base = sampleLines('产品专员', '2024.07—2025.06');
    const first = canonicalize(mergeFacts(read(base, '甲.docx'), read(base, '甲.pdf')));
    adoptBaseline(first.facts, first.conflicts, true, true);
    expect(first.facts.find((item) => item.text.includes('邮箱'))?.confirmed).toBe(true);
    const other = base.map((line, index) => (index === 1 ? { ...line, text: '电话：13800000000　邮箱：newa@example.com' } : line));
    const later = canonicalize(
      mergeFacts(
        first.facts,
        read(other, '乙.docx').map((item) => ({ ...item, sources: item.sources.map((source) => ({ ...source, modifiedAt: '2026-11-01T00:00:00Z' })) })),
      ),
    );
    const adoption = adoptBaseline(later.facts, later.conflicts, true);
    const mails = later.facts.filter((item) => item.text.includes('邮箱') && item.section === '基本信息');
    expect(mails.length).toBeGreaterThan(1);
    // The older address is no longer confirmed, the newer one is provisional, and both wait for the user.
    expect(mails.find((item) => item.text.includes('newa'))?.provisional).toBe(true);
    expect(mails.find((item) => !item.text.includes('newa'))?.confirmed).toBe(false);
    expect(adoption.provisional).toBeGreaterThan(0);
  });

  it('reopens the earlier wording when only the new file is adopted, as a file import does', () => {
    const base = sampleLines('产品专员', '2024.07—2025.06');
    const first = canonicalize(mergeFacts(read(base, '甲.pdf'), read(base, '甲.docx')));
    adoptBaseline(first.facts, first.conflicts, true, true);
    const other = base.map((line, index) => (index === 4 ? { ...line, text: '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 1 天' } : line));
    const later = canonicalize(
      mergeFacts(
        first.facts,
        read(other, '乙.docx').map((item) => ({ ...item, sources: item.sources.map((source) => ({ ...source, modifiedAt: '2026-11-01T00:0:00Z' })) })),
      ),
    );
    // An import adopts only what it brought in — the older file is not in the list.
    const incoming = later.facts.filter((fact) => fact.sources.some((source) => source.file === '乙.docx'));
    expect(incoming.some((fact) => fact.text.includes('降到 2 天'))).toBe(false);
    reopenDisputed(later.facts, later.conflicts);
    adoptBaseline(incoming, later.conflicts, true, true);
    const pair = later.facts.filter((fact) => fact.kind === 'bullet' && fact.text.includes('降到'));
    expect(pair).toHaveLength(2);
    // One wording: neither can be quoted.
    expect(eligibleFacts(later.facts, true).filter((fact) => pair.includes(fact))).toEqual([]);
  });

  it('keeps one project when files spell its title a little differently', () => {
    const project = (title: string) =>
      read(
        linesOf([
          ['项目经历', { bold: true }],
          [title, { bold: true }],
          ['面向城市快递场景研究协同调度问题，构建兼顾时窗与容量的优化模型', { listItem: true }],
        ]),
        '样例.docx',
      );
    const older = project('基于三维仿真的动态智能化高速公路交通组织管理研究｜项目经历 2024.01 – 2025.05');
    const newer = project('基于三维仿真的动态智能化高速公路交通组织管理关键技术研究 2024.01 – 2025.05').map((item) => ({
      ...item, sources: item.sources.map((source) => ({ ...source, modifiedAt: '2026-11-01T00:00:00Z' })),
    }));
    const canonical = canonicalize(mergeFacts(older, newer));
    expect(new Set(canonical.facts.filter((item) => item.kind === 'bullet').map((item) => item.group)).size).toBe(1);
    // The two titles are the user's choice, reported as such.
    expect(canonical.conflicts.find((item) => item.type === 'title')?.candidates).toHaveLength(2);
  });

  it('rejoins a paragraph the PDF reader cut into consecutive lines', () => {
    const group = '课题｜项目经历 2024.03 – 2025.03';
    const from = (file: string) => ({ sources: [{ file, location: '第 1 页' }] });
    // The PDF reader cut the paragraph inside the word "学习".
    const cut = [
      fact('p1', '项目经历', group, 'bullet', '产品设计：搭建多场景仿真模型，标定相关参数；仿真模型和学', from('样例.pdf')),
      fact('p2', '项目经历', group, 'bullet', '习方法结合，验证整体模型的有效性。', from('样例.pdf')),
    ];
    const whole = fact('w', '项目经历', group, 'bullet', '产品设计：搭建多场景仿真模型，标定相关参数；仿真模型和学习方法结合，验证整体模型的有效性。', from('样例.docx'));
    const merged = mergeFacts(cut, [whole]);
    expect(merged).toHaveLength(1);
    // The Word wording is kept, and the paragraph is known from both files.
    expect(merged[0].text).toBe(whole.text);
    expect(merged[0].sources.map((source) => source.file).sort()).toEqual(['样例.docx', '样例.pdf']);
  });

  it('leaves apart consecutive PDF lines that do not read as another paragraph', () => {
    const group = '课题｜项目经历 2024.03 – 2025.03';
    const from = (file: string) => ({ sources: [{ file, location: '第 1 页' }] });
    const cut = [
      fact('p1', '项目经历', group, 'bullet', '产品设计：搭建多场景仿真模型，标定相关参数；仿真模型和学', from('样例.pdf')),
      fact('p2', '项目经历', group, 'bullet', '习方法结合，验证整体模型的有效性。', from('样例.pdf')),
    ];
    const other = fact('w', '项目经历', group, 'bullet', '产品设计：搭建多场景仿真模型，标定相关参数；仿真模型和其他方法结合。', from('样例.docx'));
    expect(mergeFacts(cut, [other])).toHaveLength(3);
  });
});

describe('cutting a job description into requirements', () => {
  const requirements = splitRequirements(CUSTOMER_SERVICE_JD);

  it('keeps each requirement as the recruiter wrote it', () => {
    expect(requirements.map((item) => item.text)).toContain('负责智能客服系统的产品规划与设计，输出高质量的产品原型和文档。');
    expect(requirements.map((item) => item.text)).toContain('精通Axure等产品原型设计工具。');
  });

  it('separates duties from must-haves and leaves out where to send the résumé', () => {
    expect(requirements.find((item) => item.text.startsWith('负责智能客服'))?.kind).toBe('职责');
    expect(requirements.find((item) => item.text.startsWith('本科及以上'))?.kind).toBe('硬性要求');
    expect(requirements.some((item) => /zhaopin@|简历投递/.test(item.text))).toBe(false);
  });

  it('leaves out the job title line when it carries a salary range', () => {
    const titled = splitRequirements(['产品经理（15k-25k）', '岗位描述', ...CUSTOMER_SERVICE_JD.split('\n')].join('\n'));
    expect(titled.some((item) => /产品经理（15k|薪资|k-/.test(item.text))).toBe(false);
    expect(titled.length).toBe(requirements.length);
  });

  it('keeps who does what for whom instead of a bare keyword', () => {
    const feedback = requirements.find((item) => item.text.startsWith('基于用户反馈'));
    expect(feedback?.concepts).toContain('用户反馈与迭代');
    expect(feedback?.concepts).toContain('数据分析');
  });
});

describe('choosing paragraphs for a job', () => {
  const facts = sampleFacts();
  const customer = tailor({ facts, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages: 1 });
  const robot = tailor({ facts, requirements: splitRequirements(WAREHOUSE_ROBOT_JD), background: '', pages: 1 });

  const rank = (picks: { factId: string }[], id: string) => picks.findIndex((pick) => pick.factId === id);

  it('selects for the job: the answering experience gets the requirement, the other only a summary line', () => {
    // Sections keep their usual order on the page; what changes is which experience carries the job's requirements.
    expect(customer.picks.find((pick) => pick.factId === 'b1')?.requirementIds.length).toBeGreaterThan(0);
    expect(customer.picks.find((pick) => pick.factId === 'b2')?.reason).toBe('该段经历的核心描述');
    expect(robot.picks.find((pick) => pick.factId === 'b2')?.requirementIds.length).toBeGreaterThan(0);
    expect(robot.picks.find((pick) => pick.factId === 'b1')?.reason).toBe('该段经历的核心描述');
    // Inside one experience the paragraphs that answer the job come first.
    const robotIntern = robot.picks.filter((pick) => ['b2', 'b3'].includes(pick.factId)).map((pick) => pick.factId);
    expect(robotIntern.indexOf('b3')).toBeGreaterThan(robotIntern.indexOf('b2'));
  });

  it('explains each choice with the requirement it answers', () => {
    const answered = customer.picks.find((pick) => pick.factId === 'b1');
    expect(answered?.requirementIds.length).toBeGreaterThan(0);
    expect(answered?.reason).toMatch(/回应/);
    for (const pick of [...customer.picks, ...robot.picks]) {
      const source = facts.find((item) => item.id === pick.factId);
      expect(source).toBeDefined();
      expect(pick.text).toBe(source?.text);
      expect(pick.original).toBe(source?.text);
    }
  });

  it('takes one wording of a paragraph, whichever step would take its other version', () => {
    const group = facts.find((item) => item.id === 'h1')?.group ?? '';
    const reworded = [
      ...facts,
      fact('b1b', '工作经历', group, 'bullet', '负责客服工单流程的梳理，上线后处理时长从 4.5 天降到了 2 天'),
      fact('b1c', '工作经历', group, 'bullet', '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天，沉淀了工单分析方法'),
    ];
    for (const pages of [1, 2] as const) {
      const picked = tailor({ facts: reworded, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages }).picks.map((pick) => pick.factId);
      expect(picked.filter((id) => ['b1', 'b1b', 'b1c'].includes(id))).toHaveLength(1);
      expect(picked).toContain('b1');
    }
  });

  it('keeps one summary on one page, however relevant a second one is', () => {
    const withSummaries = [
      ...facts,
      fact('s1', '个人简介', 's1', 'bullet', '具备客服工单流程与智能客服系统的产品经验，擅长数据分析与产品迭代'),
      fact('s2', '个人简介', 's2', 'bullet', '熟悉用户反馈与数据分析，能推动产品体验持续迭代'),
    ];
    const picked = tailor({ facts: withSummaries, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages: 1 }).picks;
    expect(picked.filter((pick) => ['s1', 's2'].includes(pick.factId))).toHaveLength(1);
  });

  it('leaves out a line that is only a job title and its organisation', () => {
    const group = facts.find((item) => item.id === 'h1')?.group ?? '';
    // The heading that line belongs to may still be waiting for the user's decision.
    const disputed = { ...facts.find((item) => item.id === 'h1')!, confirmed: false };
    const withEcho = [...facts.filter((item) => item.id !== 'h1'), disputed, fact('echo', '工作经历', '标题行', 'bullet', '客服专员 某某科技有限公司'), fact('b1d', '工作经历', group, 'bullet', '负责客服机器人的原型设计，输出需求文档')];
    expect(tailor({ facts: withEcho, requirements: splitRequirements(WAREHOUSE_ROBOT_JD), background: '', pages: 2 }).picks.map((pick) => pick.factId)).not.toContain('echo');
  });

  it('keeps the employer, the degree and the contact details whatever the job', () => {
    for (const id of ['name', 'phone', 'h1', 'h2', 'h3']) {
      expect(customer.picks.map((pick) => pick.factId)).toContain(id);
      expect(robot.picks.map((pick) => pick.factId)).toContain(id);
    }
  });

  it('never quotes an unconfirmed paragraph', () => {
    const locked = facts.map((item) => (item.id === 'b1' ? { ...item, confirmed: false } : item));
    const output = tailor({ facts: locked, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages: 1 });
    expect(output.picks.map((pick) => pick.factId)).not.toContain('b1');
    expect(locked.find((item) => item.id === 'b1')?.confirmed).toBe(false);
  });

  it('quotes a paragraph marked provisional only as such, keeping its wording', () => {
    // The caller (the service) decides whether provisional paragraphs are allowed at all.
    const allowed = facts.map((item) => (item.id === 'b1' || item.id === 'h1' ? { ...item, confirmed: false, provisional: true } : item));
    const output = tailor({ facts: allowed, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages: 1 });
    const heading = output.picks.find((pick) => pick.factId === 'h1');
    expect(output.picks.map((pick) => pick.factId)).toContain('b1');
    // The experience is still named by its heading, not by a subtitle standing in for it.
    expect(heading?.text).toBe(facts.find((item) => item.id === 'h1')?.text);
    expect(output.picks.find((pick) => pick.factId === 'b1')?.text).toBe(facts.find((item) => item.id === 'b1')?.text);
  });

  it('says plainly what the material does not prove, and keeps it out of the résumé', () => {
    const robotRequirements = splitRequirements(WAREHOUSE_ROBOT_JD);
    const architecture = robot.evidence[robotRequirements.findIndex((item) => item.text.startsWith('熟悉仓储'))];
    // Being on site is not knowing robot hardware.
    expect(architecture?.type).toBe('transferable');
    expect(architecture?.note).toContain('尚无依据——机器人、软硬件架构');
    const customerRequirements = splitRequirements(CUSTOMER_SERVICE_JD);
    const planning = customer.evidence[customerRequirements.findIndex((item) => item.text.startsWith('负责智能客服'))];
    expect(planning?.type).toBe('direct');
    expect(planning?.note).toContain('客服工单');
    // A sentence nothing in the material touches is a gap, and is never printed on the résumé.
    const alone = tailor({ facts, requirements: splitRequirements('1. 负责竞品分析与市场调研。'), background: '', pages: 1 });
    expect(alone.evidence[0]).toMatchObject({ type: 'gap', factIds: [] });
    expect(alone.gaps).toHaveLength(1);
    expect(plainText(buildSections(facts, alone.picks, '产品经理'))).not.toMatch(/未找到对应经历/);
  });

  it('does not pass a course report off as delivered work', () => {
    const learning = facts.find((item) => item.id === 'b3');
    expect(learning?.delivery).toBe('learning');
    // It ranks below the internship that actually touched the warehouse.
    expect(rank(robot.picks, 'b3')).toBeGreaterThan(rank(robot.picks, 'b2'));
    const report = robot.picks.find((pick) => pick.factId === 'b3');
    // And if it is quoted, it is quoted as written.
    expect(report?.text ?? '设备调度仿真课程的学习报告').toBe(learning?.text);
  });

  it('gives an experience with nothing relevant its most relevant paragraph, not a bare heading', () => {
    const work = plainText(buildSections(facts, robot.picks, '产品经理'));
    expect(work).toContain('负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天');
  });

  it('obeys what the user took out and put back by hand', () => {
    const revised = tailor({ facts, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages: 1, removed: ['b1'], pinned: ['b3'] });
    expect(revised.picks.map((pick) => pick.factId)).not.toContain('b1');
    expect(revised.picks.find((pick) => pick.factId === 'b3')?.reason).toBe('你手动选入');
  });

  it('lets the company background move experience up or down between jobs', () => {
    const pair: Fact[] = [
      fact('x1', '工作经历', '甲项目', 'bullet', '梳理客服流程并完成验收测试'),
      fact('x2', '工作经历', '乙项目', 'bullet', '梳理仓储分拣流程并完成验收测试'),
    ];
    const requirement: Requirement = { id: 'r0', kind: '职责', text: '负责产品的验收测试。', concepts: ['测试与验收'] };
    const flat = tailor({ facts: pair, requirements: [requirement], background: '', pages: 1 });
    const logistics = tailor({ facts: pair, requirements: [requirement], background: '公司为仓储物流场景提供分拣与搬运解决方案', pages: 1 });
    expect(flat.picks.map((pick) => pick.factId)).toEqual(['x1', 'x2']);
    expect(logistics.picks.map((pick) => pick.factId)).toEqual(['x2', 'x1']);
  });
});

describe('checking what a model suggests', () => {
  const original = '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天';

  it('accepts a rewording that claims exactly the same thing', () => {
    expect(rewriteIsHonest(original, '梳理客服工单流程，上线后处理时长从 4.5 天降到 2 天')).toBe(true);
  });

  it('rejects a changed figure, negation or scope', () => {
    expect(rewriteIsHonest(original, '负责客服工单流程梳理，上线后处理时长从 4.5 天降到 1 天')).toBe(false);
    expect(rewriteIsHonest(original, '负责客服工单流程梳理，上线后未降低处理时长，仍为 2 天')).toBe(false);
    expect(rewriteIsHonest(original, '负责客服工单流程梳理，上线后全部处理时长从 4.5 天降到 2 天')).toBe(false);
  });

  it('rejects a prototype passed off as live, or the other way round', () => {
    expect(rewriteIsHonest('完成客服机器人的原型设计', '完成客服机器人的上线设计')).toBe(false);
    expect(rewriteIsHonest('制作了调度仿真的学习报告', '落地了调度仿真系统')).toBe(false);
  });

  it('rejects a sentence that says something else entirely', () => {
    expect(rewriteIsHonest(original, '主导智能制造产线的全面数字化升级')).toBe(false);
    expect(rewriteIsHonest(original, '')).toBe(false);
    expect(rewriteIsHonest(original, '梳理客服工单流程。\n处理时长从 4.5 天降到 2 天')).toBe(false);
  });

  it('keeps only well-formed suggestions about real paragraphs', () => {
    const facts = sampleFacts();
    const requirements = splitRequirements(CUSTOMER_SERVICE_JD);
    const raw = JSON.stringify([
      { factId: 'b1', requirementId: requirements[0].id, text: '梳理客服工单流程，上线后处理时长从 4.5 天降到 2 天', reason: '直接对应客服系统迭代' },
      { factId: 'b2', requirementId: requirements[0].id, text: '主导搬运机器人量产交付 120 台', reason: '编造' },
      { factId: 'no-such-paragraph', requirementId: requirements[0].id, text: '无此段落', reason: 'x' },
      { factId: 'b1', requirementId: requirements[0].id, text: '重复', reason: 'x' },
    ]);
    const { accepted, rejected } = parseRewrites(raw, new Set(facts.map((item) => item.id)), new Set(requirements.map((item) => item.id)), new Map(facts.map((item) => [item.id, item.text])));
    expect(accepted.map((item) => item.factId)).toEqual(['b1']);
    expect(rejected).toBe(3);
  });

  it('falls back to the original wording when the answer is not JSON', () => {
    const result = parseRewrites('抱歉，我无法完成这个请求。', new Set(['b1']), new Set(['r1']), new Map([['b1', original]]));
    expect(result.accepted).toEqual([]);
  });

  it('does not pass the original wording off as a rewrite', () => {
    const result = parseRewrites(JSON.stringify([{ factId: 'b1', requirementId: 'r1', text: original, reason: '与要求直接对应' }]), new Set(['b1']), new Set(['r1']), new Map([['b1', original]]));
    // Nothing was changed, so nothing is a rewrite — and nothing was rejected either.
    expect(result).toMatchObject({ accepted: [], rejected: 0, unchanged: 1 });
  });
});

describe('the résumé a draft becomes', () => {
  const facts = sampleFacts();
  const output = tailor({ facts, requirements: splitRequirements(CUSTOMER_SERVICE_JD), background: '', pages: 1 });
  const sections = buildSections(facts, output.picks, '智能客服产品经理');

  it('prints the job applied for under the name, never a past title', () => {
    const info = sections.find((section) => section.type === 'personal_info')?.content as Record<string, string>;
    expect(info.jobTitle).toBe('智能客服产品经理');
    expect(info.fullName).toBe('测试甲');
    expect(info.email).toBe('testa@example.com');
  });

  it('keeps employer, title and dates of each experience, and its paragraphs under it', () => {
    const work = sections.find((section) => section.type === 'work_experience')?.content as { items: Record<string, unknown>[] };
    expect(work.items).toHaveLength(1);
    expect(work.items[0]).toMatchObject({ company: '某某科技有限公司', position: '客服专员', startDate: '2025-01', endDate: '2026-01' });
    expect(work.items[0].highlights).toEqual(['负责客服工单流程梳理，上线后处理时长从 4.5 天降到 2 天']);
    const education = sections.find((section) => section.type === 'education')?.content as { items: Record<string, unknown>[] };
    expect(education.items[0]).toMatchObject({ institution: '某某大学', degree: '硕士', endDate: '2024-06' });
  });

  it('carries nothing but résumé text: no reasons, sources or gaps', () => {
    const text = plainText(sections);
    expect(text).not.toMatch(/回应|未找到对应经历|样例\.docx|第 \d+ 段/);
    expect(text).toContain('测试甲');
  });

  it('names an internship as what the file called it, not as a second work experience', () => {
    const facts = finalizeFacts(structureLines(linesFromText('# 实习经历\n售前工程师（实习）｜某某科技有限公司 2024.03 – 2024.09\n- 参与产品测试与效果评估', '样例.docx'), '样例.docx').facts);
    const picks = facts.map((fact) => ({ factId: fact.id, text: fact.text, original: fact.text, requirementIds: [], reason: '' }));
    const work = buildSections(facts, picks, '产品经理').filter((section) => section.type === 'work_experience');
    expect(work.map((section) => section.title)).toEqual(['实习经历']);
    expect((work[0].content as { items: Record<string, unknown>[] }).items[0]).toMatchObject({ company: '某某科技有限公司', position: '售前工程师（实习）' });
  });

  it('prints the period of a project once when its heading starts with it', () => {
    const facts = finalizeFacts(
      structureLines(linesFromText('# 项目经历\n2024.03-2025.03基于三维仿真的动态智能化高速公路交通组织管理关键技术研究\n- 需求调研：针对高速路匝道交织区通行效率低下的行业痛点', '样例.docx'), '样例.docx').facts,
    );
    const picks = facts.map((fact) => ({ factId: fact.id, text: fact.text, original: fact.text, requirementIds: [], reason: '' }));
    const projects = buildSections(facts, picks, '产品经理').find((section) => section.type === 'projects');
    const items = (projects?.content as { items: Record<string, unknown>[] }).items;
    expect(items[0]).toMatchObject({ name: '基于三维仿真的动态智能化高速公路交通组织管理关键技术研究', startDate: '2024-03', endDate: '2025-03' });
    expect(plainText(projects ? [projects] : [])).not.toMatch(/2024-03 - 2025-03.*2024-03 - 2025-03/);
  });
});

describe('finding the company site', () => {
  it('unwraps search redirects and leaves out job boards', () => {
    // https://www.example.com/ in the form Bing's redirect parameter carries it.
    const html = [
      '<h2><a href="https://www.bing.com/search?q=x&amp;u=a1aHR0cHM6Ly93d3cuZXhhbXBsZS5jb20v">某某科技 官网</a></h2>',
      '<h2><a href="https://www.zhipin.com/gongsi/1.html">某某科技招聘</a></h2>',
    ].join('');
    const found = parseSearchResults(html);
    expect(found).toHaveLength(1);
    expect(found[0].url).toContain('example.com');
  });

  describe('reading the page a job link points at', () => {
    const posting = (company: string) => `<html><head><title>岗位详情</title></head><body>机会编号 JD1 岗位：产品经理 ${company} 负责产品需求收集与定义。工作地点：某某市</body></html>`;
    const portal = '<html><head><title>某某集团招聘</title></head><body>选择我们的理由 自主成长 搭建机会均等的发展平台 提供完善的职业培训与晋升体系。</body></html>';
    const ownSite = '<html><head><title>某某机器人</title></head><body>某某机器人专注协作机器人的研发，为工厂提供搬运与分拣的智能装备解决方案。</body></html>';
    const emptySearch = '<html><body>没有结果</body></html>';

    async function lookup(html: Record<string, string>, extra: { officialLink?: string } = {}) {
      vi.stubGlobal('fetch', async (url: string) => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, url, text: async () => html[new URL(url).hostname === 'cn.bing.com' ? 'search' : new URL(url).pathname === '/' ? 'home' : 'page'] ?? '' }));
      try {
        return await researchCompany({ company: '某某机器人（某某集团·创业团队）', link: 'https://recruit.example-group.com/job/1', ...extra });
      } finally {
        vi.unstubAllGlobals();
      }
    }

    it('does not take a parent group\'s recruiting site as the company\'s own background', async () => {
      const result = await lookup({ page: posting(''), home: portal, search: emptySearch });
      expect(result.status).toBe('unverified');
      expect(result.background).toBe('');
      expect(result.message).toContain('官网');
    });

    it('does not use the site\'s home page when only the posting names the company', async () => {
      const result = await lookup({ page: posting('某某机器人'), home: portal, search: emptySearch });
      expect(result.status).not.toBe('official');
      expect(result.background).toBe('');
    });

    it('reads the company\'s background when the site is its own', async () => {
      const result = await lookup({ page: posting('某某机器人'), home: ownSite, search: emptySearch });
      expect(result.status).toBe('official');
      expect(result.background).toContain('协作机器人');
    });

    it('takes whole sentences only, not the site\'s menu or slogans', async () => {
      const menu = '<html><head><title>某某机器人</title></head><body>某某机器人 产品中心 协作机器人 解决方案 重新定义人机协作 让机器人走进每一家工厂 作为专注协作机器人的企业，某某机器人为工厂提供搬运与分拣的智能装备解决方案。</body></html>';
      const result = await lookup({ page: posting('某某机器人'), home: menu, search: emptySearch });
      expect(result.background).toBe('作为专注协作机器人的企业，某某机器人为工厂提供搬运与分拣的智能装备解决方案。');
    });

    it('trusts an official link the user supplied', async () => {
      const result = await lookup({ page: ownSite, search: emptySearch }, { officialLink: 'https://www.example-robot.com/about' });
      expect(result.status).toBe('official');
      expect(result.background.length).toBeGreaterThan(0);
    });
  });
});
