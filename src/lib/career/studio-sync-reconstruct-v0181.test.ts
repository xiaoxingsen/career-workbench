import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0181-test-${process.pid}-${Date.now()}`);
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
import {
  createJob,
  generateDraft,
  getDraft,
  saveEditorSections,
  updateDraftAgentPrefs,
} from './service';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-v0181';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'deepseek',
  modelId: 'deepseek-chat',
} as unknown as LanguageModel;

const WORK_GROUP = '汇通金科｜产品经理｜2023.04–至今';
const EDU_GROUP = '华东理工大学｜计算机科学与技术 本科｜2018.09–2022.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '姓名：陈序',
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
    text: '最初的旧版个人简介文案。',
    tags: ['产品规划'],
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
    text: '数据分析：SQL、原型设计、PRD撰写',
    tags: ['SQL'],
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
    text: '旧表导出：每天早晚手工勾兑银行回单旧表格与零星人工巡检单据。',
    tags: ['清分对账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
  {
    id: 'fact-proj-1-h',
    section: '项目经历',
    group: '旧版Excel对账小工具｜产品助理｜2022.08–2023.02',
    block: '旧版Excel对账小工具｜产品助理｜2022.08–2023.02',
    kind: 'header',
    text: '旧版Excel对账小工具｜产品助理｜2022.08–2023.02',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L7' }],
  },
  {
    id: 'fact-proj-1-b',
    section: '项目经历',
    group: '旧版Excel对账小工具｜产品助理｜2022.08–2023.02',
    block: '旧版Excel对账小工具｜产品助理｜2022.08–2023.02',
    kind: 'bullet',
    text: '人工录入：整理历史静态台账表字段，辅助运营人员核对出入账记录。',
    tags: ['台账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L8' }],
  },
];

function makeStreamResult(payload: unknown, reasoning = '已分析完成。') {
  const jsonText = JSON.stringify(payload);
  return {
    fullStream: (async function* () {
      yield { type: 'reasoning-delta', id: 'r0', text: reasoning };
      yield { type: 'text-delta', id: 't0', text: jsonText.slice(0, 90) };
      yield { type: 'text-delta', id: 't0', text: jsonText.slice(90) };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 1500, outputTokens: 380 },
      };
    })(),
    totalUsage: Promise.resolve({ inputTokens: 1500, outputTokens: 380 }),
  };
}

describe('v0.18.1: Revision conflict self-healing, atomic agent-prefs & clean-slate 深度重构', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0181 tester',
        email: 'v0181@example.com',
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
      note: 'init v0181 test',
    });

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: '多渠道清分日切与五态挂账核销架构',
          sourceGroup: '个人项目素材',
          category: '方案设计',
          positioning: 'portfolio_case',
          summary: '统一清分账期批次键、5态异常挂账自动重跑与备付金水位预警闭环。',
          contentSnippet: '设计待核查/自动重试/通道补单/人工挂账/核销完结五态状态机，日均自动核销 94% 差异单。',
          domains: ['清分结算', '状态机', '资金对账'],
        },
        {
          title: 'Agent 智能对账排障助手PRD',
          sourceGroup: '个人项目素材',
          category: 'PRD',
          positioning: 'portfolio_case',
          summary: '结合 RAG 检索通道报错规范与人工确认闸门，自动定位长短款根因。',
          contentSnippet: '建立通道回执溯源与可解释风险核查工作流，大幅缩短运营排查时长。',
          domains: ['Agent', 'RAG', '风控核查'],
        },
      ],
    });
  });

  afterAll(async () => {
    await (adapter as unknown as { close?: () => Promise<void> }).close?.();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. updateDraftAgentPrefs 原子更新偏好：不改变 revision，也不覆盖既有 holisticPlan 与消息历史', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '汇付清算',
      title: '清分高级产品经理',
      jd: '负责跨渠道清分对账状态机与异常处置平台建设。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    const composed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      synthesisScaleId: 'graft',
      allowLocalFallback: true,
    });
    const revBefore = composed.draft.revision;
    const planBefore = composed.draft.overrides.holisticPlan;
    const msgsBefore = composed.draft.overrides.agentSession?.messages.length ?? 0;

    const afterPrefs = await updateDraftAgentPrefs(TEST_USER_ID, draft.id, {
      synthesisScaleId: 'reconstruct',
      pinnedMaterialIds: ['mat-custom-pin'],
    });

    expect(afterPrefs.revision).toBe(revBefore);
    expect(afterPrefs.overrides.agentSession?.synthesisScaleId).toBe('reconstruct');
    expect(afterPrefs.overrides.agentSession?.pinnedMaterialIds).toEqual(['mat-custom-pin']);
    expect(afterPrefs.overrides.holisticPlan?.generatedAt).toBe(planBefore?.generatedAt);
    expect(afterPrefs.overrides.agentSession?.messages.length).toBe(msgsBefore);
  });

  it('2. 过期 expectedRevision 自愈：右侧手改推高 revision 后，传入过期版本号追问/局部改稿/重生成均不报 409 且返回最新 revision', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '网联清算所',
      title: '清分架构产品经理',
      jd: '负责清分结算状态机与智能排障 Agent 中台落地。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });
    const initComposed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });
    const staleRevision = 1;

    // 通过在线编辑器保存两次，把服务端 revision 推高到 > 2
    const live1 = await resumeRepository.findById(initComposed.draft.resumeId);
    const secs1 = (live1!.sections as ResumeSection[]).map((s) =>
      s.type === 'summary'
        ? { ...s, content: { text: '【手工保留第一次编辑】专注高并发清分与异常挂账闭环。' } }
        : s,
    );
    const saved1 = await saveEditorSections(TEST_USER_ID, initComposed.draft.resumeId, secs1 as never, initComposed.draft.revision);
    expect(saved1?.revision).toBe(initComposed.draft.revision + 1);

    const live2 = await resumeRepository.findById(initComposed.draft.resumeId);
    const secs2 = (live2!.sections as ResumeSection[]).map((s) =>
      s.type === 'summary'
        ? { ...s, content: { text: '【手工保留最终版】5 年跨渠道清分与 Agent 对账排障专家。' } }
        : s,
    );
    const saved2 = await saveEditorSections(TEST_USER_ID, initComposed.draft.resumeId, secs2 as never, saved1!.revision);
    expect(saved2!.revision!).toBeGreaterThan(staleRevision);

    // 传入严重过期的 expectedRevision = 1 进行纯追问 -> 绝不 409，返回最新 revision
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'respond_only',
        replyMarkdown: '本版主要参考了《多渠道清分日切与五态挂账核销架构》。',
      }),
    );
    const qaTurn = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '刚才用了哪几篇参考资料？',
      expectedRevision: staleRevision,
      model: STUB_MODEL,
    });
    expect(qaTurn.mutatedResume).toBe(false);
    expect(qaTurn.draft.revision).toBe(saved2!.revision);
    expect((qaTurn.resume as { revision?: number }).revision).toBe(saved2!.revision);

    // 传入过期 expectedRevision = 1 进行局部改稿 -> 自动对齐基线版本执行，保留手改简介
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '已升级第1段项目为清分排障中台，并保留你的手改简介。',
        patch: {
          projectUpdates: {
            mode: 'replace_index',
            targetIndex: 0,
            items: [
              {
                header: '智能清分与差异挂账处置平台｜产品负责人｜2024.01–2024.11',
                bullets: ['五态自动重跑：建立待核查/自动重试/补单/人工挂账/完结闭环。'],
                provenance: {
                  masterBasis: '汇通金科清分底座',
                  materialIds: [],
                  borrowedSummary: '融入多渠道清分五态核销与 Agent 排障架构',
                  rationale: '对齐 JD 状态机与智能排障要求',
                },
              },
            ],
          },
        },
      }),
    );
    const editTurn = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '把第1段项目改成智能清分与差异挂账处置平台，保留个人简介不动',
      expectedRevision: staleRevision,
      model: STUB_MODEL,
    });
    expect(editTurn.mutatedResume).toBe(true);
    expect(editTurn.draft.revision).toBe(saved2!.revision! + 1);
    expect((editTurn.resume as { revision?: number }).revision).toBe(editTurn.draft.revision);
    const sumAfterEdit = (editTurn.resume.sections as ResumeSection[]).find((s) => s.type === 'summary');
    expect((sumAfterEdit?.content as { text?: string })?.text).toContain('【手工保留最终版】');

    // 传入过期 expectedRevision = 1 重生成整份简历 -> 也不抛 409
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        strategySummary: ['重构清分工作重心并合成全新项目矩阵'],
        summary: '重塑后的简介：聚焦跨渠道清分状态机与 AI 排障Agent。',
        skills: ['清分对账：多渠道日切、五态挂账、Agent 排障工作流'],
        workExperiences: [
          {
            anchorId: 'fact-work-h1',
            bullets: ['清分架构升级：主导跨渠道清分规则重构，落地五态挂账核销链路。'],
          },
        ],
        projects: [
          {
            header: '跨渠道清分日切与 Agent 排障中台｜核心产品经理｜2024.02–至今',
            bullets: ['智能排障闭环：通过 RAG 与异常规则自动定位差异长短款，自动核销率提升至 94%。'],
          },
        ],
        metricsToVerify: [],
      }),
    );
    const recomposed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      synthesisScaleId: 'reconstruct',
      expectedRevision: staleRevision,
      model: STUB_MODEL,
    });
    expect(recomposed.draft.revision).toBeGreaterThan(editTurn.draft.revision);
    expect(recomposed.holisticPlan.synthesisScaleId).toBe('reconstruct');
  });

  it('3. 深度重构真正生效：意图直达 full_recompose，且干净重排时不注入旧草稿与原句措辞、不带占位符冲突规则', async () => {
    const intent1 = classifyUserIntent({
      userMessage: '按深度重构重新排布整份简历',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(intent1.category).toBe('full_recompose');
    expect(intent1.policy).toBe('direct_mutate');

    const intent2 = classifyUserIntent({
      userMessage: '深度重构一下',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(intent2.category).toBe('full_recompose');
    expect(intent2.policy).toBe('direct_mutate');

    const job = await createJob(TEST_USER_ID, {
      company: '银联国际',
      title: '清分清算产品专家',
      jd: '负责多渠道清分账期日切规则、差异挂账自动处置与备付金合规核查中台建设。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    // 先生成一版 graft 尺度初稿
    await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      synthesisScaleId: 'graft',
      allowLocalFallback: true,
    });

    // 切换到 reconstruct（深度重构）再次通盘生成，捕获传给模型的 prompt
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        strategySummary: ['彻底摆脱旧表导出句式，按 JD 核心职责重塑清分与备付金项目矩阵'],
        summary: '深耕跨渠道清分结算规则引擎、异常挂账状态机与 Agent 智能排障的产品专家。',
        skills: ['清分对账架构：日切批次键、五态挂账状态机、备付金二清合规校验'],
        workExperiences: [
          {
            anchorId: 'fact-work-h1',
            bullets: [
              '清分日切重构：抽象多通道统一账期批次键，消除跨零点长短款归属错位。',
              '异常自动核销：搭建五态挂账流转机制并串联通道回执自动重跑。',
            ],
          },
        ],
        projects: [
          {
            header: '跨渠道智能清分与五态挂账中台｜产品负责人｜2024.03–至今',
            bullets: ['规则引擎重构：设计备付金水位预警与差异单自动化处置链路。'],
          },
        ],
        metricsToVerify: [],
      }),
    );

    const out = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      synthesisScaleId: 'reconstruct',
      model: STUB_MODEL,
    });

    expect(out.holisticPlan.synthesisScaleId).toBe('reconstruct');
    expect(out.draft.previewText).toContain('汇通金科');
    expect(out.draft.previewText).toContain('华东理工大学');

    const passedPrompt = String(
      (mockStreamText.mock.calls[0]?.[0] as { prompt?: string } | undefined)?.prompt ?? '',
    );
    expect(passedPrompt).toContain('【深度重构（Reconstruct）强制执行清单】');
    expect(passedPrompt).toContain('businessDomainHint');
    expect(passedPrompt).not.toContain('当前已有草稿核心片段');
    expect(passedPrompt).not.toContain('每天早晚手工勾兑银行回单旧表格');
    expect(passedPrompt).not.toContain('旧版Excel对账小工具');
    expect(passedPrompt).not.toContain('[建议核填量级');
  });

  it('4. 过滤文档噪声板块并保证定制板块（荣誉奖项/教育要点/删除自定义板块）编辑与预览 1:1 持久化同步', async () => {
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 2,
      facts: [
        ...MASTER_FACTS,
        {
          id: 'fact-edu-hl',
          section: '教育背景',
          group: EDU_GROUP,
          block: EDU_GROUP,
          kind: 'bullet',
          text: '主修课程：运筹学、软件工程与分布式系统',
          tags: [],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: 'master.md', location: 'L9' }],
        },
        {
          id: 'fact-award-b',
          section: '荣誉奖项',
          group: '荣誉奖项',
          block: '荣誉奖项',
          kind: 'bullet',
          text: '中国智能交通科创大赛全国前10',
          tags: ['获奖'],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: 'master.md', location: 'L10' }],
        },
        {
          id: 'fact-noise-b',
          section: '项目说明',
          group: '基本信息｜验证结论',
          block: '项目说明',
          kind: 'bullet',
          text: '本文件摘自《使用说明-V1.0.md》：84项单元测试全部通过。',
          tags: [],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: 'readme.md', location: 'L1' }],
        },
      ],
      conflicts: [],
      note: 'with awards and doc-meta noise',
    });

    const job = await createJob(TEST_USER_ID, {
      company: '招银云创',
      title: '清分系统产品经理',
      jd: '负责清分规则与自动化对账体系建设。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    const composed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });

    // 1. composeTailoredResumeForDraft 应保留真实「荣誉奖项」，自动过滤文档说明噪声「项目说明」
    expect(composed.draft.previewText).toContain('中国智能交通科创大赛全国前10');
    expect(composed.draft.previewText).not.toContain('使用说明-V1.0.md');
    expect(composed.draft.overrides.removed).toContain('fact-noise-b');

    // 2. 在线编辑器修改「荣誉奖项」description 与「教育背景」highlights，同时显式注入并删除「测试记录」自定义板块
    const liveBefore = await resumeRepository.findById(composed.draft.resumeId);
    const nextSections = (liveBefore!.sections as ResumeSection[]).map((sec) => {
      if (sec.type === 'education') {
        const items = ((sec.content as { items?: Array<Record<string, unknown>> })?.items ?? []).map(
          (ed) => ({
            ...ed,
            highlights: ['主修课程：运筹优化与智能清分系统（已在线补充）'],
          }),
        );
        return { ...sec, content: { items } };
      }
      if (sec.type === 'custom' && sec.title === '荣誉奖项') {
        const items = ((sec.content as { items?: Array<Record<string, unknown>> })?.items ?? []).map(
          (it) => ({
            ...it,
            description: '中国智能交通科创大赛全国前10\n2024 MathorCup 数学建模一等奖',
          }),
        );
        return { ...sec, content: { items } };
      }
      return sec;
    });

    const saved = await saveEditorSections(
      TEST_USER_ID,
      composed.draft.resumeId,
      nextSections as never,
      composed.draft.revision,
    );
    expect(saved?.revision).toBe(composed.draft.revision + 1);

    const afterSaveResume = await resumeRepository.findById(composed.draft.resumeId);
    const savedSections = (afterSaveResume!.sections ?? []) as ResumeSection[];
    const awardSec = savedSections.find((s) => s.type === 'custom' && s.title === '荣誉奖项');
    expect(JSON.stringify(awardSec?.content)).toContain('MathorCup');
    const eduSec = savedSections.find((s) => s.type === 'education');
    expect(JSON.stringify(eduSec?.content)).toContain('已在线补充');

    // 3. 删除「荣誉奖项」自定义板块并保存后，预览和 picks 都不再包含已删除板块内容
    const withoutAward = (afterSaveResume!.sections as ResumeSection[]).filter(
      (s) => !(s.type === 'custom' && s.title === '荣誉奖项'),
    );
    const savedDelete = await saveEditorSections(
      TEST_USER_ID,
      composed.draft.resumeId,
      withoutAward as never,
      saved!.revision,
    );
    expect(savedDelete?.revision).toBe(saved!.revision! + 1);
    const draftAfterDelete = await getDraft(TEST_USER_ID, draft.id);
    expect(draftAfterDelete?.overrides.removed).toContain('fact-award-b');
    expect(draftAfterDelete?.previewText).not.toContain('MathorCup');
  });
});
