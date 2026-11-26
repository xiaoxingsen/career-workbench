import { describe, expect, it } from 'vitest';
import { buildSections } from '@/lib/career/render';
import { finalizeFingerprint } from '@/lib/career/service';
import type { Fact, Pick as FactPick } from '@/lib/career/types';

const pickOf = (fact: Fact): FactPick => ({
  factId: fact.id,
  text: fact.text,
  original: fact.text,
  requirementIds: [],
  reason: '合成用例',
});

const fact = (over: Partial<Fact> & Pick<Fact, 'id' | 'text'>): Fact => ({
  section: '工作经历',
  group: '合成公司 | 产品经理',
  block: '合成公司 | 产品经理',
  kind: 'bullet',
  tags: [],
  confirmed: true,
  delivery: 'unknown',
  numbers: [],
  sources: [{ file: '合成简历.docx', location: '第 1 段' }],
  ...over,
});

/**
 * Regressions for the third review item: entry ids that survive a rebuild, and
 * a final that freezes everything it was made from.
 *
 * Synthetic data only — no real résumé, no model call, no network.
 */
describe('entry ids', () => {
  const heading = fact({ id: 'h1', kind: 'header', text: '2021.03-2023.05 产品经理 | 合成公司' });

  it('does not collide when two entries happen to have the same name length', () => {
    // The old id was `item-${group.length}-${parts.name.length}`, so two entries
    // with equally long names produced one id and the editor edited the wrong row.
    const other = fact({ id: 'h2', kind: 'header', group: '另一家 | 产品经理', block: '另一家 | 产品经理', text: '2019.01-2020.12 产品经理 | 另一家' });
    const sections = buildSections(
      [heading, other, fact({ id: 'b1', text: '合成职责一' })],
      [pickOf(heading), pickOf(other), pickOf(fact({ id: 'b1', text: '合成职责一' }))],
      '产品经理',
    );

    const work = sections.find((section) => section.type === 'work_experience');
    const ids = ((work?.content as { items: { id: string }[] }).items ?? []).map((item) => item.id);

    expect(ids).toEqual(['h1', 'h2']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps the same id when the picks arrive in a different order', () => {
    const bullet = fact({ id: 'b1', text: '合成职责一' });
    const forward = buildSections([heading, bullet], [pickOf(heading), pickOf(bullet)], '产品经理');
    const backward = buildSections([heading, bullet], [pickOf(bullet), pickOf(heading)], '产品经理');

    const idOf = (sections: ReturnType<typeof buildSections>) =>
      ((sections.find((section) => section.type === 'work_experience')?.content as { items: { id: string }[] }).items)[0].id;

    expect(idOf(forward)).toBe('h1');
    expect(idOf(backward)).toBe(idOf(forward));
  });
});

describe('final fingerprint', () => {
  const base = {
    title: '产品经理',
    template: 'classic',
    sections: [{ type: 'summary', title: '个人简介', visible: true, content: { text: '合成简介' } }],
    jd: '负责合成产品的规划。',
    sources: [{ factId: 'b1', text: '合成职责一', original: '合成职责一', sources: [], requirementIds: [] }],
    theme: { bodySize: 'medium' },
  };

  it('is stable for the same everything', () => {
    expect(finalizeFingerprint(base)).toBe(finalizeFingerprint({ ...base }));
  });

  it('changes when the job description changes', () => {
    // A final made for one job must not be reused for another one that happens
    // to produce the same lines.
    expect(finalizeFingerprint({ ...base, jd: '负责另一件合成产品的规划。' })).not.toBe(finalizeFingerprint(base));
  });

  it('changes when the sources change', () => {
    expect(finalizeFingerprint({ ...base, sources: [] })).not.toBe(finalizeFingerprint(base));
  });

  it('changes when the theme the files were made with changes', () => {
    expect(finalizeFingerprint({ ...base, theme: { bodySize: 'small' } })).not.toBe(finalizeFingerprint(base));
  });
});
