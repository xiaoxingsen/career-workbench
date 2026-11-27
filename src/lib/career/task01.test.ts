import { describe, expect, it } from 'vitest';
import { buildSections } from '@/lib/career/render';
import { buildInterviewSystemPrompt } from '@/lib/ai/interview-prompts';
import { getPresetInterviewer } from '@/lib/interview/interviewers';
import type { Fact, Pick as FactPick } from '@/lib/career/types';
import type { ResumeSection } from '@/lib/career/render';

/**
 * Ticket 01: the printed contact details must be the ones this draft decided.
 *
 * The independent review changed the only e-mail to a new value, saw the source
 * panel update, and then found the old value in the preview, in the frozen
 * sections and in both downloaded files. The cause was the header fallback to
 * "the first matching paragraph in the master". These tests keep that fallback
 * from coming back.
 */

const field = (id: string, group: string, text: string, extra: Partial<Fact> = {}): Fact => ({
  id,
  section: '基本信息',
  group,
  kind: 'field',
  text,
  block: text,
  confirmed: true,
  tags: [],
  delivery: 'unknown',
  numbers: [],
  sources: [{ file: '合成母稿.md', location: '第 3 行' }],
  ...extra,
});

const pickOf = (fact: Fact, text = fact.text): FactPick => ({
  factId: fact.id,
  text,
  original: fact.text,
  requirementIds: [],
  reason: '合成用例',
});

const headerOf = (sections: ResumeSection[]) => {
  const header = sections.find((section) => section.type === 'personal_info');
  return header?.content as { fullName: string; email: string; phone: string; location: string };
};

describe('header fields follow the draft, not the master', () => {
  it('prints the edited value instead of the original master text', () => {
    const old = field('m-email', '邮箱', '邮箱：old@example.invalid');
    const facts = [old];
    const edited = pickOf(old, '邮箱：new@example.invalid');

    const sections = buildSections(facts, [edited], '产品经理');
    expect(headerOf(sections).email).toBe('new@example.invalid');
  });

  it('prints only the candidate that was selected', () => {
    const recent = field('m-email-new', '邮箱', '邮箱：new@example.invalid', { confirmed: true });
    const older = field('m-email-old', '邮箱', '邮箱：old@example.invalid', { archived: true });
    // The master keeps both paragraphs; the draft selected the newer one.
    const sections = buildSections([older, recent], [pickOf(recent)], '产品经理');
    expect(headerOf(sections).email).toBe('new@example.invalid');
  });

  it('leaves a deliberately removed field empty', () => {
    const old = field('m-email', '邮箱', '邮箱：old@example.invalid');
    const name = field('m-name', '姓名', '姓名：合成张三');

    // The user removed the e-mail pick; the master still has the paragraph.
    const sections = buildSections([old, name], [pickOf(name)], '产品经理');
    const header = headerOf(sections);
    expect(header.email).toBe('');
    expect(header.fullName).toBe('合成张三');
  });

  it('treats an explicit empty value as cleared, not as missing', () => {
    const email = field('m-email', '邮箱', '邮箱：old@example.invalid');
    const cleared = pickOf(email, '');

    const sections = buildSections([email], [cleared], '产品经理');
    expect(headerOf(sections).email).toBe('');
  });

  it('applies the same rule to name, phone and location', () => {
    const name = field('m-name', '姓名', '姓名：合成张三');
    const phone = field('m-phone', '电话', '电话：13000000000');
    const place = field('m-place', '住址', '住址：合成市合成区');
    const facts = [name, phone, place];

    const edited = [
      pickOf(name, '姓名：合成李四'),
      pickOf(phone, '电话：13111111111'),
      // location not picked at all
    ];

    const header = headerOf(buildSections(facts, edited, '产品经理'));
    expect(header.fullName).toBe('合成李四');
    expect(header.phone).toBe('13111111111');
    expect(header.location).toBe('');
  });

  it('keeps the frozen sections the file is rendered from', () => {
    const email = field('m-email', '邮箱', '邮箱：old@example.invalid');
    const sections = buildSections([email], [pickOf(email, '邮箱：new@example.invalid')], '产品经理');
    // Nothing in the render path re-reads the master: the same section object
    // is what finalizeDraft and startInterview store.
    const once = JSON.stringify(sections);
    const twice = JSON.stringify(buildSections([email], [pickOf(email, '邮箱：new@example.invalid')], '产品经理'));
    expect(once).toBe(twice);
    expect(once).toContain('new@example.invalid');
    expect(once).not.toContain('old@example.invalid');
  });
});

describe('the interview reads the same frozen header', () => {
  it('gives the model the frozen section text, old value nowhere', () => {
    const email = field('m-email', '邮箱', '邮箱：old@example.invalid');
    const sections = buildSections([email], [pickOf(email, '邮箱：new@example.invalid')], '产品经理');
    const prompt = buildInterviewSystemPrompt({
      interviewer: getPresetInterviewer('hr', 'zh')!,
      jobDescription: '负责产品规划',
      resumeContent: JSON.stringify(sections),
      maxQuestions: 5,
      locale: 'zh',
    });
    expect(prompt).toContain('new@example.invalid');
    expect(prompt).not.toContain('old@example.invalid');
  });
});
