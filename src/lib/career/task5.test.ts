import { describe, expect, it } from 'vitest';
import { buildSections } from '@/lib/career/render';
import { parseProjectDoc, PROJECT_SECTION } from '@/lib/career/project-doc';
import type { Fact, Pick as FactPick } from '@/lib/career/types';

/**
 * Task 5 of the rework plan: what a document is allowed to become.
 *
 * An independent review found the project 使用说明 was read as a résumé — its
 * table of contents became a person called "姓名：一、功能清单", and 23 system
 * descriptions were filed under 基本信息. It also found an internship inferred
 * from the duties of a full-time role, and contact fields that could change
 * state between the screen and the exported file. Everything below runs on
 * synthetic text.
 */

const pick = (fact: Fact): FactPick => ({
  factId: fact.id,
  text: fact.text,
  original: fact.text,
  requirementIds: [],
  reason: '合成用例',
});

const fact = (patch: Partial<Fact> & Pick<Fact, 'id' | 'section' | 'group' | 'kind' | 'text'>): Fact => ({
  block: patch.group,
  tags: [],
  confirmed: true,
  delivery: 'unknown',
  numbers: [],
  sources: [{ file: '合成简历.docx', location: '第 1 段' }],
  ...patch,
});

const PROJECT_DOC = `# 供应商考核结算系统 使用说明 V1.0

## 一、功能清单

| 功能 | 说明 |
| --- | --- |
| 供应商主数据 | 维护供应商与考核周期 |
| 结算单生成 | 按周期生成结算单并推送审批 |

## 二、操作步骤

先登录，再选择供应商。这一段是操作提示，不是功能也不是贡献。

## 三、验证状态

- 结算单生成：84 条单元测试通过
- 导出：尚未验证

## 四、工作经历

2019-2022 某公司 某职位
`;

describe('a project document is read as a project document', () => {
  const parsed = parseProjectDoc(PROJECT_DOC, '使用说明-V1.0.md');

  it('reads only the authorised sections', () => {
    // 操作步骤 and 工作经历 must not leak in.
    expect(parsed.facts.some((item) => item.text.includes('先登录'))).toBe(false);
    expect(parsed.facts.some((item) => item.text.includes('某公司'))).toBe(false);
    expect(parsed.facts.length).toBe(4);
  });

  it('never invents a person out of the table of contents', () => {
    expect(parsed.facts.some((item) => item.section === '基本信息')).toBe(false);
    expect(parsed.facts.some((item) => item.text.startsWith('姓名'))).toBe(false);
    expect(parsed.facts.every((item) => item.section === PROJECT_SECTION)).toBe(true);
  });

  it('says which paragraphs are functions and which are verification results', () => {
    const groups = parsed.facts.map((item) => item.tags[0]);
    expect(groups).toEqual(['系统功能', '系统功能', '验证结论', '验证结论']);
    expect(parsed.facts[0].group).toContain('供应商考核结算系统');
  });

  it('leaves every paragraph unconfirmed for the user to claim', () => {
    expect(parsed.facts.every((item) => item.confirmed === false)).toBe(true);
    expect(parsed.facts.every((item) => item.note && item.note.length > 0)).toBe(true);
  });

  it('keeps the source position of each paragraph', () => {
    expect(parsed.facts[0].sources[0].file).toBe('使用说明-V1.0.md');
    expect(parsed.facts[0].sources[0].location).toMatch(/^第 \d+ 行$/);
  });

  it('gives the same ids when the same document is read again', () => {
    const again = parseProjectDoc(PROJECT_DOC, '使用说明-V1.0.md');
    expect(again.facts.map((item) => item.id)).toEqual(parsed.facts.map((item) => item.id));
  });

  it('honours a narrower authorisation', () => {
    const onlyFunctions = parseProjectDoc(PROJECT_DOC, '使用说明-V1.0.md', ['功能清单']);
    expect(onlyFunctions.facts.length).toBe(2);
    expect(onlyFunctions.facts.every((item) => item.tags[0] === '系统功能')).toBe(true);
  });

  it('marks first-person work as claimed, still for confirmation', () => {
    const withVoice = parseProjectDoc(`${PROJECT_DOC}\n## 功能清单\n\n我负责设计了结算单生成模块。\n`, 'x.md', ['功能清单']);
    const claimed = withVoice.facts.find((item) => item.text.includes('我负责'));
    expect(claimed?.tags[0]).toBe('本人贡献');
    expect(claimed?.confirmed).toBe(false);
  });
});

describe('internship identity comes from the heading, not the duties', () => {
  const heading = fact({
    id: 'h-intern',
    section: '工作经历',
    group: '售前工程师（实习）｜深圳交投科技有限公司｜2024.03-2024.09',
    block: '售前工程师（实习）｜深圳交投科技有限公司｜2024.03-2024.09',
    kind: 'header',
    text: '售前工程师（实习）｜深圳交投科技有限公司｜2024.03-2024.09',
    entry: { org: '深圳交投科技有限公司', title: '售前工程师', start: '2024.03', end: '2024.09', current: false, internship: true },
  });
  const duty = fact({
    id: 'b-intern',
    section: '工作经历',
    group: heading.group,
    block: heading.group,
    kind: 'bullet',
    text: '参与产品测试与效果评估，形成闭环。',
  });

  it('moves a heading that says 实习 into 实习经历, once', () => {
    const sections = buildSections([heading, duty], [pick(heading), pick(duty)], '产品经理');
    const intern = sections.find((section) => section.title === '实习经历');
    const work = sections.find((section) => section.title === '工作经历');
    expect(intern?.content.items).toHaveLength(1);
    expect((intern?.content.items as { position: string }[])[0].position).toContain('实习');
    expect(work).toBeUndefined();
  });

  it('keeps a full-time role that trains interns where it is', () => {
    const fullTime = fact({
      id: 'h-full',
      section: '工作经历',
      group: '储备网点负责人｜顺丰速运深莞区｜2025.07-2026.05',
      block: '储备网点负责人｜顺丰速运深莞区｜2025.07-2026.05',
      kind: 'header',
      text: '储备网点负责人｜顺丰速运深莞区｜2025.07-2026.05',
      entry: { org: '顺丰速运深莞区', title: '储备网点负责人', start: '2025.07', end: '2026.05', current: false },
    });
    const trains = fact({
      id: 'b-full',
      section: '工作经历',
      group: fullTime.group,
      block: fullTime.group,
      kind: 'bullet',
      text: '负责带培训实习生 6 名，管理网点日常运营。',
    });
    const sections = buildSections([fullTime, trains], [pick(fullTime), pick(trains)], '产品经理');
    expect(sections.find((section) => section.title === '实习经历')).toBeUndefined();
    const work = sections.find((section) => section.title === '工作经历');
    expect((work?.content.items as { position: string }[])[0].position).toBe('储备网点负责人');
  });
});

describe('the e-mail printed is the one this draft selected', () => {
  const old = fact({ id: 'm-old', section: '基本信息', group: '邮箱', kind: 'field', text: '邮箱：old@example.com' });
  const confirmedNew = fact({ id: 'm-new', section: '基本信息', group: '邮箱', kind: 'field', text: '邮箱：new@example.com' });
  const provisionalNew = fact({
    id: 'm-new-prov',
    section: '基本信息',
    group: '邮箱',
    kind: 'field',
    text: '邮箱：latest@example.com',
    confirmed: false,
    provisional: true,
  });
  const name = fact({ id: 'm-name', section: '基本信息', group: '姓名', kind: 'field', text: '姓名：合成人' });
  const emailOf = (facts: Fact[], picks: FactPick[]) => {
    const header = buildSections(facts, picks, '产品经理')[0];
    return (header.content as { email: string }).email;
  };

  it('uses the confirmed wording the draft selected', () => {
    expect(emailOf([name, old, confirmedNew], [pick(name), pick(confirmedNew)])).toBe('new@example.com');
  });

  it('uses a provisional wording when the draft selected it, and never the disused one', () => {
    // The old address is archived by the conflict resolution; it must not come back.
    const archivedOld = { ...old, archived: true };
    expect(emailOf([name, archivedOld, provisionalNew], [pick(name), pick(provisionalNew)])).toBe('latest@example.com');
  });

  it('prints nothing rather than guessing when no e-mail was selected', () => {
    // Ticket 01: the header used to fall back to the first e-mail paragraph in
    // the master, which is how an address the draft had dropped came back into
    // the printed file. A draft that selected no e-mail prints none.
    expect(emailOf([name, old, confirmedNew], [pick(name)])).toBe('');
    expect(emailOf([name], [pick(name)])).toBe('');
  });
});
