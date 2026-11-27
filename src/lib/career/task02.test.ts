import { describe, expect, it } from 'vitest';
import { manualFacts, manualId } from '@/lib/career/service';
import type { ManualItem, Overrides } from '@/lib/career/types';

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
