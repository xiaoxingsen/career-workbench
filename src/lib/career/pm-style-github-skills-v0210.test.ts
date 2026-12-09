import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0210-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

const mockGenerateText = vi.hoisted(() => vi.fn());
const mockStreamText = vi.hoisted(() => vi.fn());

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
    streamText: mockStreamText,
  };
});

vi.mock('@/lib/pdf/generate-pdf', () => ({
  generatePdf: vi.fn(async () => Buffer.from('%PDF-1.4\n%stub')),
}));

vi.mock('./pdf', () => ({
  countPdfPages: vi.fn(async () => 1),
}));

import { eq } from 'drizzle-orm';
import type { LanguageModel } from 'ai';
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  careerDrafts,
  careerJobs,
  careerMasterRevisions,
  careerPromptPacks,
  careerRagChunks,
  careerReferenceMaterials,
} from '@/lib/db/schema-career';
import { classifyUserIntent } from './optimizer/agent-intent';
import {
  BUILTIN_AGENT_SKILLS,
  listAllAgentSkills,
  matchSkillForInput,
} from './optimizer/agent-skills';
import { composeTailoredResumeForDraft } from './optimizer/holistic-composer';
import { recommendPromptPackKeyForJob } from './optimizer/pm-rubric';
import { upsertPromptPack } from './optimizer/prompts';
import { runResumeAgentTurn } from './optimizer/resume-agent';
import { createJob, generateDraft, getDraft, updateDraftAgentPrefs } from './service';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-v0210';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'deepseek',
  modelId: 'deepseek-chat',
} as unknown as LanguageModel;

const WORK_GROUP = '智链数科｜高级产品经理｜2022.05–至今';
const EDU_GROUP = '浙江大学｜计算机科学与技术 本科｜2016.09–2020.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '姓名：林致远',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-summary-1',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '4 年 B 端与 AI Agent 产品经验，主导多模态工单诊断与智能调度平台从 0 到 1 落地。',
    tags: ['AI Agent', 'B端'],
    confirmed: true,
    delivery: 'live',
    numbers: ['4'],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-work-1-hdr',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'header',
    text: WORK_GROUP,
    tags: ['AI Agent'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    entry: {
      org: '智链数科',
      title: '高级产品经理',
      start: '2022.05',
      end: '至今',
      current: true,
    },
    sources: [{ file: 'master.md', location: 'L3' }],
  },
  {
    id: 'fact-work-1-a',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: '需求建模：梳理客服排障 SOP 并抽象 Prompt 路由与 RAG 检索评测流水线，提升复杂问题首解率。',
    tags: ['RAG', 'Prompt'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L4' }],
  },
  {
    id: 'fact-proj-1-hdr',
    section: '项目经历',
    group: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
    block: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
    kind: 'header',
    text: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
    tags: ['评测', 'Agent'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L5' }],
  },
  {
    id: 'fact-proj-1-a',
    section: '项目经历',
    group: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
    block: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
    kind: 'bullet',
    text: '评测闭环：搭建离线 Golden Set 评测集并持续追踪幻觉率与召回率指标。',
    tags: ['评测', 'Agent'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
  {
    id: 'fact-edu-1',
    section: '教育背景',
    group: EDU_GROUP,
    block: EDU_GROUP,
    kind: 'field',
    text: EDU_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L7' }],
  },
];

function makeStreamResult(payload: unknown, reasoning = '已按当前 PM 文风与 JD 匹配生成。') {
  const jsonText = JSON.stringify(payload);
  return {
    fullStream: (async function* () {
      yield { type: 'reasoning-delta', id: 'r0', text: reasoning };
      yield { type: 'text-delta', id: 't0', text: jsonText };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 1200, outputTokens: 280 },
      };
    })(),
    totalUsage: Promise.resolve({ inputTokens: 1200, outputTokens: 280 }),
  };
}

describe('v0.21.0: Per-Job PM Writing Styles + GitHub Open-Source Slash Skills', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0210 tester',
        email: 'v0210@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    mockGenerateText.mockReset();
    mockStreamText.mockReset();
    await db.delete(careerRagChunks).where(eq(careerRagChunks.userId, TEST_USER_ID));
    await db.delete(careerDrafts).where(eq(careerDrafts.userId, TEST_USER_ID));
    await db.delete(careerJobs).where(eq(careerJobs.userId, TEST_USER_ID));
    await db.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, TEST_USER_ID));
    await db.delete(careerPromptPacks).where(eq(careerPromptPacks.userId, TEST_USER_ID));
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));

    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0210 test',
    });
  });

  afterAll(async () => {
    await adapter.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('recommends matching PM writing style based on job title and JD keywords', () => {
    expect(
      recommendPromptPackKeyForJob({
        title: 'AI Agent 产品经理',
        jd: '负责大模型 RAG 检索工作流、Agent Tool Calling 编排与 Golden Set 评测闭环。',
      }).packKey,
    ).toBe('pm_ai_eval');

    expect(
      recommendPromptPackKeyForJob({
        title: 'B端供应链 SaaS 产品经理',
        jd: '负责企业多租户权限审批流、ERP 业财系统对接与可配置表单引擎抽象。',
      }).packKey,
    ).toBe('pm_b2b_abstract');

    expect(
      recommendPromptPackKeyForJob({
        title: '现场交付 / 具身机器人产品经理',
        jd: '具备场站园区现场实施、产线稽核及遥操作 Sim2Real 交付经验者优先。',
      }).packKey,
    ).toBe('pm_ops_transition');

    expect(
      recommendPromptPackKeyForJob({
        title: '高级产品总监 / P7 产品专家',
        jd: '制定跨部门产品架构演进规划、商业化战略并负责复杂取舍决策。',
      }).packKey,
    ).toBe('pm_senior_tradeoff');

    expect(
      recommendPromptPackKeyForJob({
        title: '产品经理',
        jd: '负责日常需求调研与产品迭代上线。',
      }).packKey,
    ).toBe('pm_general_real');
  });

  it('ships 8 GitHub open-source skills with sourceRepo metadata and supports custom overrides', () => {
    expect(BUILTIN_AGENT_SKILLS).toHaveLength(8);
    expect(BUILTIN_AGENT_SKILLS.map((s) => s.id)).toEqual([
      'tailor-resume',
      'ats-audit',
      'xyz-bullets',
      'humanizer',
      'tech-resume',
      'bullet-metrics',
      'interview-prep',
      'cover-pitch',
    ]);
    for (const sk of BUILTIN_AGENT_SKILLS) {
      expect(sk.sourceRepo).toBeTruthy();
      expect(sk.slash.startsWith('/')).toBe(true);
    }

    expect(matchSkillForInput('/ats-audit 帮我检查关键词覆盖', BUILTIN_AGENT_SKILLS)?.id).toBe(
      'ats-audit',
    );
    expect(matchSkillForInput('帮我做一下去AI味润色', BUILTIN_AGENT_SKILLS)?.id).toBe('humanizer');
    expect(matchSkillForInput('帮我补量化指标看看哪些数据可以核实', BUILTIN_AGENT_SKILLS)?.id).toBe(
      'bullet-metrics',
    );

    const all = listAllAgentSkills(
      [
        {
          id: 'custom-supply-chain',
          name: '供应链口吻校验',
          shortLabel: '供应链',
          slash: '/supply-tone',
          icon: '🚚',
          description: '校验仓储履约专有名词',
          executionPolicy: 'read_only',
          targetScopes: ['work'],
          triggerKeywords: ['供应链名词'],
          systemPrompt: '检查是否准确使用 OTIF 与 SKU。',
          builtin: false,
          enabled: true,
        },
      ],
      ['cover-pitch'],
    );
    expect(all.find((s) => s.id === 'cover-pitch')?.enabled).toBe(false);
    expect(all.find((s) => s.id === 'custom-supply-chain')?.enabled).toBe(true);
  });

  it('recognizes PM writing style switches in classifyUserIntent', () => {
    const intentOnly = classifyUserIntent({
      userMessage: '把文风切换成 AI Agent 评测闭环风格',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(intentOnly.category).toBe('settings_adjust');
    expect(intentOnly.policy).toBe('never_mutate');

    const intentMixed = classifyUserIntent({
      userMessage: '换用 B端痛点-抽象-复用风格，并重新润色第1段工作经历',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(intentMixed.policy).toBe('direct_mutate');
    expect(intentMixed.targetScopes).toContain('work');
  });

  it('auto-selects and persists JD-matched PM writing style on compose & allows explicit/custom overrides', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '星图智算',
      title: 'AI Agent 产品经理',
      jd: '负责大模型 Agent 工具编排、RAG 召回链路设计与 Golden Set 评测指标闭环。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    mockStreamText.mockImplementationOnce(() =>
      makeStreamResult({
        strategySummary: ['按 AI/Agent 评测闭环风格重点凸显检索与评测链路。'],
        summary: '4 年 AI Agent 与 B 端产品经验，构建多模态检索评测闭环。',
        skills: ['AI工程：RAG 检索、Prompt 编排、Golden Set 评测'],
        workExperiences: [
          {
            anchorId: 'fact-work-1-hdr',
            bullets: ['需求建模：设计 Prompt 路由与 RAG 评测流水线，支撑业务稳定上线。'],
          },
        ],
        projects: [
          {
            header: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
            bullets: ['评测闭环：搭建离线 Golden Set 评测集，持续追踪召回与幻觉表现。'],
          },
        ],
        metricsToVerify: [],
        provenance: [],
        followUpSuggestions: [],
      }),
    );

    const composeRes = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      promptPackId: 'auto',
      model: STUB_MODEL,
    });

    expect(composeRes.holisticPlan.promptPackId).toBe('pm_ai_eval');
    expect(composeRes.holisticPlan.promptPackName).toContain('AI / Agent');
    expect(composeRes.draft.overrides.agentSession?.promptPackId).toBe('auto');

    const streamCallArgs = mockStreamText.mock.calls[0]?.[0] as { prompt?: string };
    expect(streamCallArgs?.prompt).toContain('【当前岗位 PM 文风');
    expect(streamCallArgs?.prompt).toContain('AI / Agent');

    const customPack = await upsertPromptPack(TEST_USER_ID, {
      name: 'FDE 现场交付文风',
      description: '强调客户现场部署与排障交付',
      directionKey: 'general',
      stages: {
        rewrite: '用现场交付工程师视角改写要点。',
        review: '核查是否突出客户环境交付。',
      },
    });

    mockStreamText.mockImplementationOnce(() =>
      makeStreamResult({
        strategySummary: ['采用自定义 FDE 文风改写。'],
        summary: '具备客户现场部署与 Agent 交付闭环经验的产品专家。',
        skills: ['现场交付：大模型检索部署、客户端排障'],
        workExperiences: [
          {
            anchorId: 'fact-work-1-hdr',
            bullets: ['现场交付：推动大模型检索系统在客户端稳态落地。'],
          },
        ],
        projects: [
          {
            header: '企业知识库 Agent 助手｜核心产品经理｜2024.02–2024.11',
            bullets: ['评测闭环：建立上线前回归评测机制。'],
          },
        ],
        metricsToVerify: [],
        provenance: [],
        followUpSuggestions: [],
      }),
    );

    const customRes = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      promptPackId: customPack.key,
      model: STUB_MODEL,
    });
    expect(customRes.holisticPlan.promptPackId).toBe(customPack.key);
    expect(customRes.holisticPlan.promptPackName).toBe('FDE 现场交付文风');
    expect(customRes.draft.overrides.agentSession?.promptPackId).toBe(customPack.key);
  });

  it('allows Agent to switch PM writing style dynamically via update_studio_settings and persists prefs', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '远景云图',
      title: '高级产品经理',
      jd: '负责 SaaS 平台模块化抽象与 AI 工作流能力构建。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });
    await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });

    await updateDraftAgentPrefs(TEST_USER_ID, draft.id, {
      promptPackId: 'pm_general_real',
    });
    const afterPref = await getDraft(TEST_USER_ID, draft.id);
    expect(afterPref?.overrides.agentSession?.promptPackId).toBe('pm_general_real');

    mockStreamText
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'tool_call',
          tool: 'update_studio_settings',
          args: {
            promptPackId: 'pm_ai_eval',
          },
        }),
      )
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'respond_only',
          replyMarkdown:
            '已为你将该岗位的 PM 文风切换为「AI / Agent 评测闭环」风格，后续对话与重写都会沿用此风格。',
        }),
      );

    const agentRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '帮我把当前岗位文风切换成 AI Agent 评测闭环风格',
      model: STUB_MODEL,
    });

    expect(agentRes.message.settingsChanged?.some((s) => s.includes('PM 文风 →'))).toBe(true);
    expect(agentRes.draft.overrides.agentSession?.promptPackId).toBe('pm_ai_eval');
    expect(agentRes.draft.overrides.holisticPlan?.promptPackId).toBe('pm_ai_eval');
  });
});
