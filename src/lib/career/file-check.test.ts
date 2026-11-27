import { describe, expect, it } from 'vitest';
import type { ResumeSection } from '@/types/resume';
import { inspectText } from './file-check';

const sections = [
  {
    id: 's1',
    type: 'personal_info',
    title: '个人信息',
    visible: true,
    content: { fullName: '合成顾言', jobTitle: '产品经理', email: 'new@example.invalid', phone: '13000000000', location: '上海' },
  },
  {
    id: 's2',
    type: 'summary',
    title: '个人简介',
    visible: true,
    content: { text: '十年物流信息化经验，做过调度与仿真。' },
  },
  {
    id: 's3',
    type: 'work_experience',
    title: '工作经历',
    visible: true,
    content: {
      items: [
        {
          id: 'w1',
          position: '运营负责人',
          company: '合成供应链有限公司',
          highlights: ['负责区域仓配一体的日常运营与指标复盘。', '推动调度规则优化，把平均在途时间压缩了 6%。'],
        },
      ],
    },
  },
] as unknown as ResumeSection[];

const good = [
  '合成顾言',
  '产品经理',
  'new@example.invalid',
  '13000000000',
  '上海',
  '个人简介',
  '十年物流信息化经验，做过调度与仿真。',
  '工作经历',
  '运营负责人 · 合成供应链有限公司',
  '负责区域仓配一体的日常运营与指标复盘。',
  '推动调度规则优化，把平均在途时间压缩了 6%。',
  '教育背景',
].join('\n');

describe('file check', () => {
  it('passes a file that matches the frozen version', () => {
    const check = inspectText(good, sections, 'docx');
    expect(check.findings).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.radicals).toBe(0);
  });

  it('names the wrong contact detail and leaves the right one alone', () => {
    const text = good.replace('new@example.invalid', 'old@example.invalid');
    const check = inspectText(text, sections, 'pdf');
    expect(check.ok).toBe(false);
    expect(check.findings.some((item) => item.field === '邮箱')).toBe(true);
    expect(check.findings.some((item) => item.field === '电话')).toBe(false);
  });

  it('reports a paragraph that is missing from the file', () => {
    const text = good.replace('推动调度规则优化，把平均在途时间压缩了 6%。\n', '');
    const check = inspectText(text, sections, 'docx');
    expect(check.findings.some((item) => item.problem.includes('找不到'))).toBe(true);
    expect(check.findings.some((item) => item.sectionId === 's3')).toBe(true);
  });

  it('reports two paragraphs that swapped places', () => {
    const first = '负责区域仓配一体的日常运营与指标复盘。';
    const second = '推动调度规则优化，把平均在途时间压缩了 6%。';
    const text = good.replace(`${first}\n${second}`, `${second}\n${first}`);
    const check = inspectText(text, sections, 'pdf');
    expect(check.findings.some((item) => item.problem.includes('顺序'))).toBe(true);
  });

  it('reports a sentence that appears twice', () => {
    const line = '负责区域仓配一体的日常运营与指标复盘。';
    const text = good.replace(line, `${line}\n${line}`);
    const check = inspectText(text, sections, 'docx');
    expect(check.findings.some((item) => item.problem.includes('重复'))).toBe(true);
  });

  it('reports a heading that is only an image', () => {
    const text = good.replace('工作经历\n', '');
    const check = inspectText(text, sections, 'pdf');
    expect(check.findings.length).toBeGreaterThan(0);
  });

  it('marks a corrupt file as unreadable instead of clean', () => {
    const check = inspectText('', sections, 'unreadable');
    expect(check.ok).toBe(false);
    expect(check.findings[0].problem).toContain('未能读取');
  });

  it('counts radicals that make text impossible to search', () => {
    const text = good.replace('工作经历', '\u2f47\u2f5c');
    const check = inspectText(text, sections, 'pdf');
    expect(check.radicals).toBe(2);
  });
  it('names the company when the wrong one was printed', () => {
    const text = good.replace('合成供应链有限公司', '合成供应链股份有限公司');
    const check = inspectText(text, sections, 'docx');
    const finding = check.findings.find((entry) => entry.field.includes('公司名'));
    expect(finding).toBeTruthy();
    expect(finding?.expected).toBe('合成供应链有限公司');
  });

  it('reports two chapters printed in the other order', () => {
    const text = [
      '合成顾言',
      '产品经理',
      'new@example.invalid',
      '13000000000',
      '上海',
      '工作经历',
      '运营负责人 · 合成供应链有限公司',
      '负责区域仓配一体的日常运营与指标复盘。',
      '推动调度规则优化，把平均在途时间压缩了 6%。',
      '个人简介',
      '十年物流信息化经验，做过调度与仿真。',
    ].join('\n');
    const check = inspectText(text, sections, 'docx');
    expect(check.findings.some((entry) => entry.problem.includes('印在了上一节'))).toBe(true);
  });

  it('reports a paragraph that is not in the frozen version', () => {
    const text = good + '\n负责海外仓的选址与谈判，签下三处仓库。';
    const check = inspectText(text, sections, 'docx');
    expect(check.findings.some((entry) => entry.field.includes('多出的一段'))).toBe(true);
    expect(check.ok).toBe(false);
  });
});
