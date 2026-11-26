import { describe, expect, it } from 'vitest';
import { buildInterviewSystemPrompt } from '@/lib/ai/interview-prompts';
import { getPresetInterviewer, normalizeInterviewerConfig } from '@/lib/interview/interviewers';
import type { InterviewerConfig } from '@/types/interview';
import { buildSections } from '@/lib/career/render';
import type { Fact, Pick as FactPick } from '@/lib/career/types';

const pickOf = (fact: Fact): FactPick => ({
  factId: fact.id,
  text: fact.text,
  original: fact.text,
  requirementIds: [],
  reason: '合成用例',
});

/**
 * Regressions for the three blocking defects an independent review found in
 * 714b19e. Everything here runs on synthetic values — no real résumé, no model
 * call, no network.
 */

describe('interviewers sent from practice start', () => {
  it('completes a two-field config instead of storing it half-empty', () => {
    // This is exactly what the draft editor used to send: `{ type, name }`.
    const config = normalizeInterviewerConfig({ type: 'hr', name: '李雯' });

    expect(config).not.toBeNull();
    expect(config?.name).toBe('李雯');
    // The fields that were dropped are the ones the prompt builder reads.
    expect(config?.title).toBe('HR总监');
    expect(config?.focusAreas.length).toBeGreaterThan(0);
    expect(config?.style).not.toBe('');
    expect(config?.bio).not.toBe('');
  });

  it('keeps a complete config as sent', () => {
    const sent: InterviewerConfig = {
      type: 'technical',
      name: '合成技术官',
      title: '首席工程师',
      avatar: 'technical',
      bio: '合成背景',
      style: '直接',
      focusAreas: ['系统设计', '调试'],
      systemPrompt: '',
      personality: '严格',
    };

    expect(normalizeInterviewerConfig(sent)).toEqual(sent);
  });

  it('drops the request only when there is no interviewer type at all', () => {
    expect(normalizeInterviewerConfig(null)).toBeNull();
    expect(normalizeInterviewerConfig({ name: '无名' })).toBeNull();
    expect(normalizeInterviewerConfig({ type: '   ' })).toBeNull();
  });

  it('gives an unknown type a usable interviewer rather than failing', () => {
    const config = normalizeInterviewerConfig({ type: 'mystery_panel' }, 'zh');

    expect(config?.type).toBe('mystery_panel');
    expect(config?.title).toBe('面试官');
    expect(Array.isArray(config?.focusAreas)).toBe(true);
  });

  it('follows the requested locale for presets', () => {
    const en = normalizeInterviewerConfig({ type: 'hr' }, 'en');
    expect(en?.title).toBe(getPresetInterviewer('hr', 'en')?.title);
  });
});

describe('interview prompt building survives incomplete records', () => {
  const base = { jobDescription: '合成岗位：负责合成系统的产品设计。', resumeContent: '合成简历正文。', maxQuestions: 5 };

  it('does not throw for a stored round that only has type and name', () => {
    // Rounds already in users' databases look like this; the first chat request
    // used to 500 on `focusAreas.join(...)` before any model call.
    const stored = { type: 'hr', name: '李雯' } as unknown as InterviewerConfig;

    expect(() => buildInterviewSystemPrompt({ ...base, interviewer: stored, locale: 'zh' })).not.toThrow();
    const prompt = buildInterviewSystemPrompt({ ...base, interviewer: stored, locale: 'zh' });
    expect(prompt).toContain('李雯');
    expect(prompt).toContain('综合能力');
  });

  it('uses the focus areas when they exist', () => {
    const config = normalizeInterviewerConfig({ type: 'technical' }, 'zh') as InterviewerConfig;
    const prompt = buildInterviewSystemPrompt({ ...base, interviewer: config, locale: 'zh' });

    expect(prompt).toContain(config.focusAreas[0]);
  });

  it('builds an English prompt for an English round', () => {
    const stored = { type: 'hr', name: 'Lisa' } as unknown as InterviewerConfig;
    const prompt = buildInterviewSystemPrompt({ ...base, interviewer: stored, locale: 'en' });

    expect(prompt).toContain('overall capability');
    expect(prompt).toContain('Interviewer');
  });
});

describe('header and internship placement', () => {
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

  it('prints the email this draft picked, not an older one from the master', () => {
    const stale = fact({ id: 'old-mail', section: '基本信息', group: '邮箱', kind: 'field', text: '邮箱：old@example.com', confirmed: false, archived: true });
    const current = fact({ id: 'new-mail', section: '基本信息', group: '邮箱', kind: 'field', text: '邮箱：new@example.com' });

    // The draft picked the current one; the archived one is still in the master.
    const sections = buildSections([stale, current], [pickOf(current)], '产品经理');
    const header = sections.find((section) => section.type === 'personal_info');
    expect((header?.content as { email: string }).email).toBe('new@example.com');
  });

  it('moves an internship listed under 工作经历 into 实习经历 and labels it', () => {
    const heading = fact({ id: 'h', kind: 'header', text: '游隼智能（深圳）有限公司 | AI提示词工程师（实习） | 2025.03-2025.07', group: 'g1', block: 'b1' });
    const bullet = fact({ id: 'b', text: '整理客服工单并记录处理流程。', group: 'g1', block: 'b1' });
    const jobHeading = fact({ id: 'h2', kind: 'header', text: '合成物流有限公司 | 产品经理 | 2024.01-2025.02', group: 'g2', block: 'b2' });
    const jobBullet = fact({ id: 'b2', text: '负责合成系统需求梳理。', group: 'g2', block: 'b2' });

    const sections = buildSections(
      [heading, bullet, jobHeading, jobBullet],
      [heading, bullet, jobHeading, jobBullet].map(pickOf),
      '产品经理',
    );
    const work = sections.find((section) => section.title === '工作经历');
    const intern = sections.find((section) => section.title === '实习经历');

    expect((work?.content as { items: { company: string }[] }).items.map((item) => item.company)).toEqual(['合成物流有限公司']);
    expect((intern?.content as { items: { position: string }[] }).items[0].position).toContain('实习');
  });
});
