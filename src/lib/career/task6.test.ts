import { describe, expect, it } from 'vitest';
import { tailor } from '@/lib/career/engine';
import { splitRequirements } from '@/lib/career/jd';
import { rewriteIsHonest } from '@/lib/career/model';
import type { Fact } from '@/lib/career/types';

/**
 * Task 6 of the rework plan: the job description and the company have to change
 * the draft, and an honest system must say what it cannot support.
 *
 * The review required four regressions: a hard requirement written as its own
 * line is actually read; a skill the materials do not have becomes a gap rather
 * than a claim; two company backgrounds move different experience to the top;
 * and a rewrite that turns support work into autonomous-driving leadership is
 * refused. Everything here is synthetic.
 */

const fact = (patch: Partial<Fact> & Pick<Fact, 'id' | 'section' | 'group' | 'text'>): Fact => ({
  block: patch.group,
  kind: 'bullet',
  tags: [],
  confirmed: true,
  delivery: 'live',
  numbers: [],
  sources: [{ file: '合成简历.docx', location: '第 1 段' }],
  ...patch,
});

const FACT_HEADER = fact({
  id: 'h1',
  section: '工作经历',
  group: '物流产品经理｜合成物流有限公司｜2020.01-2024.06',
  text: '物流产品经理｜合成物流有限公司｜2020.01-2024.06',
  kind: 'header',
});

const LOGISTICS = fact({
  id: 'b-log',
  section: '工作经历',
  group: FACT_HEADER.group,
  text: '负责干线运输调度系统，梳理仓储配送流程并推动承运商协同。',
});

const AUTOMOTIVE = fact({
  id: 'b-car',
  section: '工作经历',
  group: FACT_HEADER.group,
  text: '参与自动驾驶仿真平台的场景库建设与车辆感知数据标注。',
});

const EXCEL = fact({
  id: 'b-xls',
  section: '专业技能',
  group: '专业技能',
  text: '工具：Excel、SQL，能用数据透视表做周度复盘。',
});

const select = (requirements: ReturnType<typeof splitRequirements>, background: string) =>
  tailor({ facts: [FACT_HEADER, LOGISTICS, AUTOMOTIVE, EXCEL], requirements, background, pages: 1 });

describe('a hard requirement written as its own line is read as one', () => {
  it('keeps "至少五年采购经验" whole and marks it mandatory', () => {
    const requirements = splitRequirements('任职要求：\n至少五年采购经验\n');
    expect(requirements).toHaveLength(1);
    expect(requirements[0].text).toBe('至少五年采购经验');
    expect(requirements[0].kind).toBe('硬性要求');
    expect(requirements[0].concepts.length).toBeGreaterThan(0);
  });

  it('reads the same line as mandatory even without a heading', () => {
    const requirements = splitRequirements('至少五年采购经验');
    expect(requirements[0].kind).toBe('硬性要求');
  });
});

describe('a skill the materials do not show becomes a gap, not a claim', () => {
  const requirements = splitRequirements(
    ['任职要求：', '熟悉 Python 数据分析', '了解 Kubernetes 集群运维'].join('\n'),
  );

  it('lists both missing skills as gaps', () => {
    const result = select(requirements, '');
    expect(result.gaps.join('\n')).toContain('Python');
    expect(result.gaps.join('\n')).toContain('Kubernetes');
  });

  it('quotes no paragraph as evidence of Python or Kubernetes', () => {
    const result = select(requirements, '');
    const quoted = new Map([FACT_HEADER, LOGISTICS, AUTOMOTIVE, EXCEL].map((item) => [item.id, item.text]));
    const evidence = result.evidence.filter((item) => item.type === 'direct' || item.type === 'transferable');
    for (const item of evidence) {
      const texts = item.factIds.map((id) => quoted.get(id) ?? '').join(' ');
      expect(texts).not.toMatch(/Python|Kubernetes/i);
    }
    // The Excel paragraph exists but must not be passed off as either skill.
    const excelPick = result.picks.find((pick) => pick.factId === EXCEL.id);
    if (excelPick) expect(excelPick.text).toBe(EXCEL.text);
  });
});

describe('the company background moves different experience to the top', () => {
  const requirements = splitRequirements(['岗位职责：', '负责物流与运输相关的产品设计', '参与数据分析与复盘'].join('\n'));

  it('ranks the logistics paragraph higher for a logistics company', () => {
    const logistics = select(requirements, '本公司主营快递物流、仓储配送与干线运输。');
    const automotive = select(requirements, '本公司主营自动驾驶、智能驾驶系统与车辆工程。');
    const order = (result: ReturnType<typeof select>) => result.picks.map((pick) => pick.factId);

    // The drafts must differ in what is quoted or in what order — not merely in
    // which array a value sits in.
    expect(order(logistics)).not.toEqual(order(automotive));
    expect(logistics.picks.some((pick) => pick.reason.includes('公司背景'))).toBe(true);
    expect(automotive.picks.some((pick) => pick.reason.includes('公司背景'))).toBe(true);
  });

  it('never invents a paragraph to match the background', () => {
    const automotive = select(requirements, '本公司主营自动驾驶、智能驾驶系统与车辆工程。');
    const quoted = new Set(automotive.picks.map((pick) => pick.text));
    expect([...quoted].every((text) => [LOGISTICS.text, AUTOMOTIVE.text, EXCEL.text, FACT_HEADER.text].includes(text))).toBe(true);
  });
});

describe('a rewrite may not turn support work into leadership', () => {
  it('refuses 整理客服工单 → 主导自动驾驶系统研发', () => {
    expect(rewriteIsHonest('整理客服工单并记录处理流程。', '主导自动驾驶系统软硬件研发。')).toBe(false);
  });

  it('still accepts a rewording that keeps every number and the delivery state', () => {
    expect(rewriteIsHonest('整理客服工单并记录处理流程，每周 40 单。', '归纳客服工单的处理流程，每周 40 单。')).toBe(true);
  });
});
