import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0190-test-${process.pid}-${Date.now()}`);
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
  careerRagChunks,
  careerReferenceMaterials,
} from '@/lib/db/schema-career';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { importReferenceMaterials } from './materials';
import { classifyUserIntent } from './optimizer/agent-intent';
import { BUILTIN_AGENT_SKILLS } from './optimizer/agent-skills';
import { composeTailoredResumeForDraft } from './optimizer/holistic-composer';
import { runResumeAgentTurn } from './optimizer/resume-agent';
import type { ResumeSection } from './render';
import { createJob, generateDraft, getDraft, reviseDraft, saveEditorSections } from './service';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-v0190';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'deepseek',
  modelId: 'deepseek-chat',
} as unknown as LanguageModel;

const WORK_GROUP = '顺丰科技｜AI产品经理｜2024.03–至今';
const EDU_GROUP = '深圳大学｜交通运输 硕士｜2022.09–2025.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '姓名',
    block: '基本信息',
    kind: 'field',
    text: '姓名：旧姓名',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-basic-phone',
    section: '基本信息',
    group: '电话',
    block: '基本信息',
    kind: 'field',
    text: '电话：13800000000',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-basic-email',
    section: '基本信息',
    group: '邮箱',
    block: '基本信息',
    kind: 'field',
    text: '邮箱：old@example.com',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-edu-1',
    section: '教育背景',
    group: EDU_GROUP,
    block: EDU_GROUP,
    kind: 'header',
    text: EDU_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-summary-1',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '聚焦 AI Agent 与行业数字化方案落地。',
    tags: ['Agent'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L3' }],
  },
  {
    id: 'fact-skills-1',
    section: '专业技能',
    group: '专业技能',
    block: '专业技能',
    kind: 'bullet',
    text: 'AI工具链：LangGraph、RAG、SQL建模',
    tags: ['RAG'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L4' }],
  },
  {
    id: 'fact-work-h1',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'header',
    text: WORK_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L5' }],
  },
  {
    id: 'fact-work-b1',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: '工具链搭建：落地内部智能体工作流与多角色人工确认闸门。',
    tags: ['Agent'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
  {
    id: 'fact-proj-1-h',
    section: '项目经历',
    group: '旧版ERP报表迁移｜产品助理｜2023.07–2024.01',
    block: '旧版ERP报表迁移｜产品助理｜2023.07–2024.01',
    kind: 'header',
    text: '旧版ERP报表迁移｜产品助理｜2023.07–2024.01',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L7' }],
  },
  {
    id: 'fact-proj-1-b',
    section: '项目经历',
    group: '旧版ERP报表迁移｜产品助理｜2023.07–2024.01',
    block: '旧版ERP报表迁移｜产品助理｜2023.07–2024.01',
    kind: 'bullet',
    text: '报表迁移：协助整理老旧静态报表字段与导出格式。',
    tags: ['ERP'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L8' }],
  },
];

function makeStreamResult(payload: unknown, reasoning = '已分析工具结果。') {
  const jsonText = JSON.stringify(payload);
  return {
    fullStream: (async function* () {
      yield { type: 'reasoning-delta', id: 'r0', text: reasoning };
      yield { type: 'text-delta', id: 't0', text: jsonText };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 1400, outputTokens: 320 },
      };
    })(),
    totalUsage: Promise.resolve({ inputTokens: 1400, outputTokens: 320 }),
  };
}

describe('v0.19.0: Agent settings & material pool control + full manual personal info editing', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0190 tester',
        email: 'v0190@example.com',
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
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));

    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0190 test',
    });

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: '旧版静态仓储台账说明',
          sourceGroup: '个人项目素材',
          category: '说明',
          positioning: 'portfolio_case',
          summary: '早期线下静态表格汇总模板，不包含大模型与算法能力。',
          contentSnippet: '仅记录手工表单录入字段与每周一次静态导出。',
          domains: ['ERP', '表格'],
        },
        {
          title: '分层智能体调度与Hook拦截架构',
          sourceGroup: '个人项目素材',
          category: '架构设计',
          positioning: 'portfolio_case',
          summary: 'L1意图路由、L2运筹求解器双校验、L3决策推荐与Hook参数拦截闭环。',
          contentSnippet: '基于DAG编排原子技能，在MILP求解与业务规则校准间闭环校验，准确率96%。',
          domains: ['Agent', 'DAG', 'MILP求解'],
        },
        {
          title: 'AI问数指标字典与证据溯源规范',
          sourceGroup: '个人项目素材',
          category: 'PRD',
          positioning: 'portfolio_case',
          summary: '用确定性指标字典约束LLM自然语言问数，杜绝口径幻觉。',
          contentSnippet: '建立可加总边界校验与源表证据行回溯，定位异常耗时降低60%。',
          domains: ['AI问数', 'RAG', '数据治理'],
        },
      ],
    });
  });

  afterAll(async () => {
    await (adapter as unknown as { close?: () => Promise<void> }).close?.();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. 意图识别区分「纯调设置/重选素材」与「调设置并立即改写简历」', () => {
    const pureSettings = classifyUserIntent({
      userMessage: '取消之前锁定的素材，把尺度调成深度重构，顺便换个现代双色模板',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(pureSettings.category).toBe('settings_adjust');
    expect(pureSettings.policy).toBe('never_mutate');

    const pureReselect = classifyUserIntent({
      userMessage: '重新选一批AI问数与Agent相关的素材，不要用之前的锁材了',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(pureReselect.category).toBe('settings_adjust');
    expect(pureReselect.policy).toBe('never_mutate');

    const settingsPlusRewrite = classifyUserIntent({
      userMessage: '把尺度调成深度重构、重选最匹配的Agent素材，并重写整份简历',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(settingsPlusRewrite.category).toBe('full_recompose');
    expect(settingsPlusRewrite.policy).toBe('direct_mutate');
  });

  it('2. Agent 对话可自主解锁旧锁材、切换尺度与模板并重选全库素材（纯调设置及联动重写均生效）', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '星图智算',
      title: 'AI FDE 产品经理',
      jd: '负责多智能体编排、AI问数指标字典与确定性规则护栏产品落地。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    const mats = await db
      .select()
      .from(careerReferenceMaterials)
      .where(eq(careerReferenceMaterials.userId, TEST_USER_ID));
    const oldErpMat = mats.find((m: { title: string }) => m.title === '旧版静态仓储台账说明')!;

    await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      synthesisScaleId: 'faithful',
      pinnedMaterialIds: [oldErpMat.id],
      allowLocalFallback: true,
    });

    // Turn A: 用户在对话中让 Agent 解锁旧素材、切尺度为深度重构、换模板、重选 Agent 相关素材
    mockStreamText
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'tool_call',
          tool: 'update_studio_settings',
          args: {
            synthesisScaleId: 'reconstruct',
            pinnedMaterialsAction: 'clear',
            template: 'modern',
          },
          reason: '按用户要求清空旧锁材并切换到深度重构尺度与现代双色模板',
        }),
      )
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'tool_call',
          tool: 'reselect_materials',
          args: {
            query: '分层智能体调度 RAG AI问数指标字典',
            count: 2,
            excludeIds: [oldErpMat.id],
            clearOldPins: true,
            replaceActiveList: true,
          },
          reason: '脱离旧素材重选最贴合 AI FDE 岗位的素材',
        }),
      )
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'respond_only',
          replyMarkdown: '已为你解锁旧必用素材、切换为「深度重构」尺度与「现代双色」模板，并重选《分层智能体调度与Hook拦截架构》等 2 篇高匹配素材。',
          proposedAction: {
            label: '✨ 按新设置重排简历',
            promptToExecute: '按深度重构与新选素材重写整份简历',
          },
        }),
      );

    const turnA = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '取消之前锁定的素材，把尺度调成深度重构、换现代双色模板，重选最匹配的AI素材',
      pinnedMaterialIds: [oldErpMat.id],
      model: STUB_MODEL,
    });

    expect(turnA.mutatedResume).toBe(false);
    expect(turnA.draft.template).toBe('modern');
    expect((turnA.resume as { template?: string }).template).toBe('modern');
    expect(turnA.draft.overrides.agentSession?.synthesisScaleId).toBe('reconstruct');
    expect(turnA.draft.overrides.agentSession?.pinnedMaterialIds).toEqual([]);
    const newMatTitles = (turnA.draft.overrides.holisticPlan?.selectedMaterials ?? []).map((m) => m.title);
    expect(newMatTitles).not.toContain('旧版静态仓储台账说明');
    expect(newMatTitles.some((t) => t.includes('智能体') || t.includes('AI问数'))).toBe(true);
    expect(turnA.message.settingsChanged?.some((s) => s.includes('深度重构'))).toBe(true);
    expect(turnA.message.settingsChanged?.some((s) => s.includes('现代双色'))).toBe(true);
    expect(turnA.message.settingsChanged?.some((s) => s.includes('重选'))).toBe(true);

    // Turn B: 联动场景 —— 一句话要求换回经典并新选素材并直接修改项目经历
    mockStreamText
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'tool_call',
          tool: 'reselect_materials',
          args: {
            query: 'AI问数指标字典',
            count: 2,
            replaceActiveList: true,
          },
          reason: '重选 AI 问数指标字典资料用于重拼项目',
        }),
      )
      .mockReturnValueOnce(
        makeStreamResult({
          action: 'patch_resume',
          replyMarkdown: '已基于新检索的《AI问数指标字典与证据溯源规范》重写第1段项目经历。',
          snapshotLabel: '重选素材并改写项目',
          patch: {
            projectUpdates: {
              mode: 'replace_index',
              targetIndex: 0,
              items: [
                {
                  header: '确定性指标字典驱动的AI问数中台｜产品负责人｜2024.06–至今',
                  bullets: ['指标字典兜底：通过可加总边界约束大模型输出，异常定位耗时降低 60%。'],
                  provenance: {
                    masterBasis: '顺丰科技工具链实战',
                    materialIds: [],
                    borrowedSummary: '融入《AI问数指标字典与证据溯源规范》核心架构',
                    rationale: '按用户要求重选素材并更新项目经历',
                  },
                },
              ],
            },
          },
        }),
      );

    const turnB = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '重新挑AI问数相关素材把第1段项目经历改写一下',
      model: STUB_MODEL,
    });

    expect(turnB.mutatedResume).toBe(true);
    expect(turnB.draft.overrides.holisticPlan?.synthesisScaleId).toBe('reconstruct');
    expect(turnB.draft.previewText).toContain('确定性指标字典驱动的AI问数中台');
  });

  it('3. 右侧手动修改个人信息全部字段（含姓名/手机/邮箱/新增微信与年龄）可保存同步并在后续重构中持久保留', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '深度求索',
      title: 'Agent 应用产品经理',
      jd: '负责多模态交互与 Agent 工具链设计。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });
    const init = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });

    const liveBefore = await resumeRepository.findById(init.draft.resumeId);
    const updatedSections = (liveBefore!.sections as ResumeSection[]).map((sec) =>
      sec.type === 'personal_info'
        ? {
            ...sec,
            content: {
              ...sec.content,
              fullName: '肖凯（已改姓名）',
              jobTitle: '高级 AI FDE 产品经理',
              phone: '17358835060',
              email: 'xk_new@example.com',
              location: '深圳·南山',
              wechat: 'xk_wechat_99',
              age: '26岁',
              yearsOfExperience: '3年经验',
              website: 'https://portfolio.example.com',
            },
          }
        : sec,
    );

    const saved = await saveEditorSections(
      TEST_USER_ID,
      init.draft.resumeId,
      updatedSections as never,
      init.draft.revision,
    );
    expect(saved?.revision).toBe(init.draft.revision + 1);

    const afterResume = await resumeRepository.findById(init.draft.resumeId);
    const piSection = ((afterResume!.sections ?? []) as ResumeSection[]).find(
      (s) => s.type === 'personal_info',
    );
    expect(piSection?.content).toMatchObject({
      fullName: '肖凯（已改姓名）',
      jobTitle: '高级 AI FDE 产品经理',
      phone: '17358835060',
      email: 'xk_new@example.com',
      location: '深圳·南山',
      wechat: 'xk_wechat_99',
      age: '26岁',
      yearsOfExperience: '3年经验',
      website: 'https://portfolio.example.com',
    });

    // 即使之后发生 reviseDraft 重建 overrides，手动新增的微信/年龄/网站和改过的姓名/电话也全部不丢失
    const rebuilt = await reviseDraft(TEST_USER_ID, draft.id, {}, saved!.revision);
    expect(rebuilt?.previewText).toContain('肖凯（已改姓名）');
    expect(rebuilt?.previewText).toContain('17358835060');
    const draftAfterRebuild = await getDraft(TEST_USER_ID, draft.id);
    expect(
      draftAfterRebuild?.overrides.added?.some(
        (m) => m.kind === 'field' && m.text === '微信：xk_wechat_99',
      ),
    ).toBe(true);
    expect(
      draftAfterRebuild?.overrides.added?.some(
        (m) => m.kind === 'field' && m.text === '年龄：26岁',
      ),
    ).toBe(true);
  });
});
