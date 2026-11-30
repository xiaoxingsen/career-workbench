import { describe, expect, it } from 'vitest';
import { computeFunnel, normalizeDebrief } from './applications';
import { aggregateSkillGaps } from './growth';
import { BUNDLE_FORMAT, BUNDLE_VERSION, EXCHANGE_FORMAT, EXCHANGE_VERSION, bundleFilename, readBundle } from './transfer';
import type { Fact } from './types';

const fact = (id: string, text: string): Fact => ({
  id,
  section: '工作经历',
  group: '智服科技｜产品经理',
  block: '智服科技｜产品经理',
  kind: 'bullet',
  text,
  tags: [],
  confirmed: true,
  delivery: 'live',
  numbers: [],
  sources: [{ file: '母稿.md', location: '第 1 段' }],
});

describe('Application tracker helpers', () => {
  it('computes stage counts and total cleanly', () => {
    const funnel = computeFunnel([
      { status: 'applied' },
      { status: 'applied' },
      { status: 'interview_1' },
      { status: 'offer' },
      { status: 'closed' },
    ]);
    expect(funnel.total).toBe(5);
    expect(funnel.applied).toBe(2);
    expect(funnel.interview_1).toBe(1);
    expect(funnel.offer).toBe(1);
    expect(funnel.closed).toBe(1);
    expect(funnel.pending).toBe(0);
  });

  it('deduplicates and trims debrief fields', () => {
    const clean = normalizeDebrief({
      weakPoints: ['指标口径 ', '指标口径', ' '],
      missingSkills: ['LangGraph', ' SQL ', 'SQL'],
      reflections: '加强量化归因表达',
    });
    expect(clean.weakPoints).toEqual(['指标口径']);
    expect(clean.missingSkills).toEqual(['LangGraph', 'SQL']);
    expect(clean.reflections).toBe('加强量化归因表达');
  });
});

describe('Skill growth gap aggregation', () => {
  it('ranks gap skills by target job hits, mandatory requirements and interview debriefs', () => {
    const skills = aggregateSkillGaps({
      masterFacts: [fact('f1', '负责智能客服产品需求设计与工单流转优化。')],
      jobs: [
        {
          id: 'job-1',
          company: 'A公司',
          title: 'AI PM',
          requirements: [
            { id: 'r1', kind: '硬性要求', text: '精通 LangGraph 多智能体编排框架。', concepts: [] },
            { id: 'r2', kind: '加分项', text: '熟悉 Redis 缓存。', concepts: [] },
          ],
        },
        {
          id: 'job-2',
          company: 'B公司',
          title: 'Agent PM',
          requirements: [
            { id: 'r3', kind: '硬性要求', text: '熟练使用 LangGraph 或 Dify 构建工作流。', concepts: [] },
          ],
        },
      ],
      drafts: [
        {
          id: 'd1',
          jobId: 'job-1',
          evidence: [
            { requirementId: 'r1', factIds: [], type: 'gap', note: '待补经历' },
            { requirementId: 'r2', factIds: [], type: 'gap', note: '待补经历' },
          ],
        },
      ],
      applications: [
        {
          jobId: 'job-2',
          debrief: { missingSkills: ['LangGraph', 'SQL 窗口函数'] },
        },
      ],
      savedRows: [],
    });

    expect(skills[0]?.skillName).toBe('LangGraph');
    expect(skills[0]?.jobFrequency).toBe(2);
    expect(skills[0]?.mandatoryHits).toBe(2);
    expect(skills[0]?.interviewHits).toBe(1);
    expect(skills.some((s) => s.skillName === 'SQL 窗口函数' && s.sourceType === 'interview')).toBe(true);
  });

  it('respects target job filter when aggregating', () => {
    const skills = aggregateSkillGaps({
      masterFacts: [fact('f1', '负责客服系统设计。')],
      jobs: [
        {
          id: 'job-1',
          company: 'A公司',
          title: 'AI PM',
          requirements: [{ id: 'r1', kind: '硬性要求', text: '精通 PyTorch 框架。', concepts: [] }],
        },
        {
          id: 'job-2',
          company: 'B公司',
          title: '数据 PM',
          requirements: [{ id: 'r2', kind: '硬性要求', text: '精通 ClickHouse 数据仓库。', concepts: [] }],
        },
      ],
      drafts: [],
      applications: [],
      savedRows: [],
      filterJobIds: ['job-2'],
    });

    expect(skills.some((s) => s.skillName === 'ClickHouse')).toBe(true);
    expect(skills.some((s) => s.skillName === 'PyTorch')).toBe(false);
  });
});

describe('Portable workbench bundle (v1 + v2)', () => {
  it('accepts legacy v1 career-workbench/master payloads via readBundle', () => {
    const v1 = {
      format: EXCHANGE_FORMAT,
      version: EXCHANGE_VERSION,
      exportedAt: '2026-11-30T10:00:00.000Z',
      scope: { includes: ['母简历'], excludes: [] },
      revisions: [
        {
          revision: 1,
          note: '导入',
          createdAt: '2026-11-30T10:00:00.000Z',
          facts: [fact('f1', '负责产品规划。')],
          conflicts: [],
        },
      ],
    };

    const parsed = readBundle(v1);
    expect(parsed.kind).toBe('master');
    if (parsed.kind === 'master') {
      expect(parsed.exchange.revisions).toHaveLength(1);
    }
  });

  it('accepts v2 career-workbench/bundle payloads with jobs, finals, applications and growth', () => {
    const v2 = {
      format: BUNDLE_FORMAT,
      version: BUNDLE_VERSION,
      exportedAt: '2026-11-30T12:00:00.000Z',
      scope: { includes: ['全量'], excludes: ['密钥'] },
      revisions: [
        {
          revision: 1,
          note: '初始',
          createdAt: '2026-11-30T10:00:00.000Z',
          facts: [fact('f1', '负责产品规划。')],
          conflicts: [],
        },
      ],
      jobs: [{ id: 'j1', company: '示例公司', title: 'PM', jd: '负责规划', link: '', requirements: [], research: {}, createdAt: '2026-11-30T10:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z' }],
      resumes: [],
      resumeSections: [],
      drafts: [],
      finals: [],
      applications: [],
      skillsGrowth: [{ id: 'g1', skillName: 'LangGraph', sourceType: 'jd_gap', targetJobIds: ['j1'], status: 'learning', learningPlan: 'step1', evidenceFactIds: [], notes: '', createdAt: '2026-11-30T10:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z' }],
    };

    const parsed = readBundle(v2);
    expect(parsed.kind).toBe('bundle');
    if (parsed.kind === 'bundle') {
      expect(parsed.bundle.jobs).toHaveLength(1);
      expect(parsed.bundle.skillsGrowth).toHaveLength(1);
    }
    expect(bundleFilename('2026-11-30T12:34:00.000Z')).toBe('工作台全量备份-20261130-1234.json');
  });

  it('rejects unsupported future bundle versions clearly', () => {
    expect(() =>
      readBundle({
        format: BUNDLE_FORMAT,
        version: 99,
        revisions: [],
      }),
    ).toThrow(/v99/);
  });
});
