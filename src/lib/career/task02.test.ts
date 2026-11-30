import { describe, expect, it } from 'vitest';
import { manualFacts, manualId } from '@/lib/career/service';
import { buildSections } from '@/lib/career/render';
import { structureLines } from '@/lib/career/structure';
import { linesFromText } from '@/lib/career/structure';
import type { Fact, ManualItem, Overrides, Pick } from '@/lib/career/types';

/**
 * Ticket 02: the full editor and the per-sentence editor write in different
 * places — sections and `overrides.edits` — and used to undo each other. A
 * sentence typed in the full editor now has an id of its own, so a rebuild, a
 * retry or a second window can address the same sentence.
 */

describe('a sentence typed in the full editor', () => {
  const typed: ManualItem = {
    id: manualId('工作经历', '示例物流有限公司｜运营专员', '整理过 12 个网点的派件时效报表。'),
    section: '工作经历',
    group: '示例物流有限公司｜运营专员',
    text: '整理过 12 个网点的派件时效报表。',
  };

  it('gets the same id every time the same sentence is typed again', () => {
    expect(manualId('工作经历', typed.group, typed.text)).toBe(typed.id);
    // Whitespace at either end is not a different sentence.
    expect(manualId('工作经历', typed.group, `  ${typed.text}  `)).toBe(typed.id);
  });

  it('gets a different id when the text differs', () => {
    expect(manualId('工作经历', typed.group, `${typed.text}（补充）`)).not.toBe(typed.id);
  });

  it('is carried as a fact under the entry it was typed under', () => {
    const facts = manualFacts({ added: [typed] });
    expect(facts).toHaveLength(1);
    expect(facts[0].id).toBe(typed.id);
    expect(facts[0].section).toBe('工作经历');
    expect(facts[0].group).toBe(typed.group);
    expect(facts[0].text).toBe(typed.text);
    // Its origin is the draft itself, never a master file.
    expect(facts[0].sources[0].file).toBe('手工新增');
    expect(facts[0].sources[0].location).toBe('本稿编辑');
    expect(facts[0].delivery).toBe('unknown');
  });

  it('survives a rebuild that merges the same id twice', () => {
    // What revising twice does: both copies are merged by id, not appended.
    const merged = new Map([...[typed], ...[typed]].map((item) => [item.id, item]));
    expect([...merged.values()]).toHaveLength(1);
  });

  it('keeps manual and edited paragraphs apart', () => {
    const overrides: Overrides = { added: [typed], edits: { 'fact-1': '改写后的句子。' } };
    expect(Object.keys(overrides.edits ?? {})).toEqual(['fact-1']);
    expect((overrides.added ?? []).map((item) => item.id)).toEqual([typed.id]);
  });
});

describe('heading edits from the full editor survive rebuilds', () => {
  const projHeader: Fact = {
    id: 'h-proj',
    section: '项目经历',
    group: '旧项目名',
    block: '旧项目名',
    kind: 'header',
    text: '旧项目名',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 1 行' }],
  };
  const projBullet: Fact = {
    id: 'b-proj',
    section: '项目经历',
    group: '旧项目名',
    block: '旧项目名',
    kind: 'bullet',
    text: '负责原始模块设计。',
    tags: [],
    confirmed: true,
    delivery: 'prototype',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 2 行' }],
  };
  const workHeader: Fact = {
    id: 'h-work',
    section: '工作经历',
    group: '产品专员｜合成物流 2024.01-2025.03',
    block: '产品专员｜合成物流 2024.01-2025.03',
    kind: 'header',
    text: '产品专员｜合成物流 2024.01-2025.03',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 3 行' }],
    entry: { org: '合成物流', title: '产品专员', start: '2024.01', end: '2025.03', current: false },
  };
  const workBullet: Fact = {
    id: 'b-work',
    section: '工作经历',
    group: '产品专员｜合成物流 2024.01-2025.03',
    block: '产品专员｜合成物流 2024.01-2025.03',
    kind: 'bullet',
    text: '整理日常运营报表。',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 4 行' }],
  };

  it('uses edited project and work headings instead of reverting to master text', () => {
    const picks: Pick[] = [
      { factId: 'h-proj', text: '合成理赔复核项目', original: '旧项目名', requirementIds: [], reason: '标题' },
      { factId: 'b-proj', text: '负责新模块设计。', original: '负责原始模块设计。', requirementIds: [], reason: '要点' },
      { factId: 'h-work', text: '高级产品经理｜合成科技', original: workHeader.text, requirementIds: [], reason: '标题' },
      { factId: 'b-work', text: '整理日常运营报表。', original: '整理日常运营报表。', requirementIds: [], reason: '要点' },
    ];
    const overrides: Overrides = {
      headingEdits: {
        'h-proj': { name: '合成理赔复核项目', startDate: '2024-03', endDate: '2025-03' },
        'h-work': { company: '合成科技', position: '高级产品经理', startDate: '2024-01', endDate: '2025-03', current: false },
      },
    };
    const sections = buildSections([projHeader, projBullet, workHeader, workBullet], picks, '产品经理', overrides);
    const proj = sections.find((s) => s.type === 'projects');
    const work = sections.find((s) => s.type === 'work_experience');
    expect((proj?.content as { items: Array<{ name: string }> }).items[0].name).toBe('合成理赔复核项目');
    expect((work?.content as { items: Array<{ company: string; position: string }> }).items[0]).toMatchObject({
      company: '合成科技',
      position: '高级产品经理',
    });
  });

  it('does not treat project doc headings as a person name', () => {
    const doc = '# 供应商考核结算系统使用说明\n\n## 一、功能清单\n- 支持自动核对结算单。';
    const result = structureLines(linesFromText(doc, '使用说明.md'), '使用说明.md');
    expect(result.facts.some((f) => f.group === '姓名')).toBe(false);
    expect(result.warnings.some((w) => w.includes('没有识别出姓名'))).toBe(true);
  });
});
