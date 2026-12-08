import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0170-test-${process.pid}-${Date.now()}`);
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
  generatePdf: vi.fn(async () => Buffer.from('%PDF-1.4\n%stub-v0170')),
}));

vi.mock('./pdf', () => ({
  countPdfPages: vi.fn(async () => 1),
}));

import { eq } from 'drizzle-orm';
import type { LanguageModel } from 'ai';
import { adapter, db, dbReady } from '@/lib/db';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { users } from '@/lib/db/schema';
import { careerMasterRevisions, careerReferenceMaterials } from '@/lib/db/schema-career';
import { importReferenceMaterials, listReferenceMaterials } from './materials';
import { searchMaterialsInPool } from './optimizer/context';
import { composeTailoredResumeForDraft } from './optimizer/holistic-composer';
import { runResumeAgentTurn } from './optimizer/resume-agent';
import { resolveSynthesisStrategy } from './optimizer/synthesis-presets';
import { findMetricPlaceholders } from './optimizer/pm-rubric';
import {
  createJob,
  finalizeDraft,
  generateDraft,
  getDraft,
  rollbackDraftToAgentSnapshot,
  saveEditorSections,
} from './service';
import type { ResumeSection as RenderResumeSection } from './render';
import type { Fact } from './types';
import type { ProjectsContent, ResumeSection, SummaryContent, WorkExperienceContent } from '@/types/resume';

const TEST_USER_ID = 'test-user-v0170';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'deepseek',
  modelId: 'deepseek-chat',
} as unknown as LanguageModel;

const WORK_GROUP = '星河智联｜产品经理｜2023.07–至今';
const EDU_GROUP = '华东理工大学｜工业工程 本科｜2018.09–2022.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '姓名：林远',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-basic-email',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '邮箱：linyuan@example.com',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-edu-h',
    section: '教育背景',
    group: EDU_GROUP,
    block: EDU_GROUP,
    kind: 'header',
    text: EDU_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    entry: { org: '华东理工大学', title: '工业工程 本科', start: '2018.09', end: '2022.06', current: false },
    sources: [{ file: 'master.md', location: 'L3' }],
  },
  {
    id: 'fact-summary',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '3年B端产品与流程中台经验，熟悉需求拆解与跨部门协同落地。',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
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
    entry: { org: '星河智联', title: '产品经理', start: '2023.07', end: '', current: true },
    sources: [{ file: 'master.md', location: 'L5' }],
  },
  {
    id: 'fact-work-b1',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: '运营协同平台：梳理跨区域网点台账核对流程，减少人工对账沟通耗时。',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
  {
    id: 'fact-proj-h1',
    section: '项目经历',
    group: '旧版后台表单优化',
    block: '旧版后台表单优化',
    kind: 'header',
    text: '旧版后台表单优化｜产品经理｜2023.08–2023.11',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L7' }],
  },
  {
    id: 'fact-proj-b1',
    section: '项目经历',
    group: '旧版后台表单优化',
    block: '旧版后台表单优化',
    kind: 'bullet',
    text: '完成基础后台字段配置。',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L8' }],
  },
];

function stubTextStream(text: string, reasoning = '已分析需求并检索相关素材。') {
  return {
    fullStream: (async function* () {
      if (reasoning) {
        yield { type: 'reasoning-delta', id: 'r0', text: reasoning };
      }
      yield { type: 'text-delta', id: 't0', text };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: {
          inputTokens: 1200,
          outputTokens: 400,
          inputTokenDetails: { cacheReadTokens: 600, noCacheTokens: 600 },
          outputTokenDetails: { reasoningTokens: 80, textTokens: 320 },
        },
      };
    })(),
  };
}

describe('v0.17.0 Interactive Resume Customization Agent & Cross-Material Synthesis', () => {
  beforeAll(async () => {
    mkdirSync(join(tempDir, 'career-materials'), { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'Test Candidate',
        email: 'v0170@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    mockGenerateText.mockReset();
    mockStreamText.mockReset();
    await db.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, TEST_USER_ID));
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: '测试基准母简历',
    });
  });

  afterAll(async () => {
    try {
      await (adapter as unknown as { close?: () => Promise<void> }).close?.();
    } catch {
      // ignore close errors
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. 解除 unassigned 封杀 + 磁盘 .md 正文深读召回 + 锁材补齐 + 初始化 Agent 会话与 S1 快照', async () => {
    // Write a detailed slice .md file on disk containing domain keywords NOT in its short snippet
    writeFileSync(
      join(tempDir, 'career-materials', 'charging-clearing-slice.md'),
      [
        '# 充电桩多方清分与异常台账状态机拆解',
        '',
        '## 核心状态机设计',
        '订单经历「充电完成 -> 待清分 -> 锁账冻结 -> T+1自动分账 -> 对账平账/差异挂起」五段状态流转，引入幂等键防止重复拨款。',
        '',
        '## 异常处理闭环',
        '针对电桩离线、预付款不足与运营商分润比例变更，建立多级校验字典与隔日补差工单。',
      ].join('\n'),
      'utf-8',
    );

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          externalId: 'mat-pinned-verified',
          title: '园区自动派单实战底稿',
          category: '亲历项目',
          positioning: 'verified_work',
          summary: '负责园区异常处理与规则分发落地。',
          contentSnippet: '实现自动路由与超时兜底策略。',
          domains: ['调度策略', 'B端'],
          valueScore: 88,
        },
        {
          externalId: 'mat-unassigned-md',
          title: '能源台账切片笔记01',
          category: '专项切片',
          // Explicitly unassigned to verify it is unlocked & searchable via disk .md body
          positioning: 'unassigned',
          summary: '业务架构专题笔记',
          contentSnippet: '简要记录',
          relPath: 'career-materials/charging-clearing-slice.md',
          domains: ['能源结算'],
          valueScore: 76,
        },
        {
          externalId: 'mat-industry-agent',
          title: 'AI Agent 评测与BadCase归因白皮书',
          category: '行业参考',
          positioning: 'domain_study',
          summary: '大模型问答评测指标体系、召回率与幻觉拦截护栏方案。',
          contentSnippet: '通过构建 GoldenSet 评测集与 BadCase 归因看板，系统性压降模型误报率。',
          domains: ['Agent', 'LLM评测'],
          valueScore: 82,
        },
      ],
    });
    const listRes = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const idPinned = listRes.items.find((m) => m.externalId === 'mat-pinned-verified')!.id;
    const idUnassignedMd = listRes.items.find((m) => m.externalId === 'mat-unassigned-md')!.id;
    const idIndustry = listRes.items.find((m) => m.externalId === 'mat-industry-agent')!.id;

    const hits = await searchMaterialsInPool({
      userId: TEST_USER_ID,
      query: '充电桩多方清分 锁账冻结 状态机 幂等',
      topK: 5,
    });
    expect(hits.length).toBe(3);
    // The unassigned .md file must rank top because its disk .md body matches exact keywords!
    expect(hits[0].material.id).toBe(idUnassignedMd);
    expect(hits[0].previewExcerpt).toContain('锁账冻结');

    const job = await createJob(TEST_USER_ID, {
      company: '未来智充科技',
      title: '高级 B端与AI产品经理',
      jd: '负责充电桩多方清分锁账状态机设计、异常处理闭环以及内部 AI Agent 评测系统规划。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    const strategy = resolveSynthesisStrategy('graft');
    expect(strategy.id).toBe('graft');

    mockStreamText.mockReturnValueOnce(
      stubTextStream(
        JSON.stringify({
          strategySummary: [
            '按进取嫁接尺度锁定星河智联与华东理工硬锚点，跨库融合能源清分与 Agent 评测素材',
          ],
          summary: '聚焦多方清分状态机与 AI Agent 评测闭环的高级B端产品经理。',
          skills: ['B端与结算：多方清分状态机、锁账幂等校验', 'AI产品工程：Agent评测集、BadCase归因'],
          workExperiences: [
            {
              anchorId: 'fact-work-h1',
              bullets: [
                '清分状态机设计：在星河智联业务体系内引入五段清分流转与锁账冻结校验机制。',
                '异常兜底治理：梳理超时与分润变更差异，建立自动化工单分级闭环。',
              ],
            },
          ],
          projects: [
            {
              header: '充电桩多方清分与智能对账中台｜核心产品经理｜2024.04–2024.11',
              bullets: [
                '场景与架构：融合清分五段状态机与幂等键防重，保证高并发分账资金零差错。',
                '异常闭环：建立差异挂起与自动核销工单流，月度对账异常处理提效 35%。',
              ],
            },
            {
              header: '企业知识库与 Agent 评测平台｜产品负责人｜2024.12–至今',
              bullets: [
                '评测机制：参考业界评测框架落地 GoldenSet 与幻觉拦截规则。',
              ],
            },
          ],
          provenance: [
            {
              section: '项目经历',
              heading: '充电桩多方清分与智能对账中台',
              masterBasis: '基于B端台账结算底稿能力',
              materialIds: [idUnassignedMd, idPinned],
              borrowedSummary: '融合五段清分状态机、锁账冻结与异常分级兜底',
              rationale: '精准命中 JD 清分锁账与异常处理核心需求',
            },
          ],
          followUpSuggestions: [
            '追问：刚才清分中台项目具体用了哪几篇素材、为什么这么拼？',
          ],
          metricsToVerify: [
            {
              section: '项目经历',
              label: '充电桩多方清分与智能对账中台',
              metricText: '35%',
              context: '参考估值，请结合实际核对',
              sourceType: 'ai_suggested',
            },
          ],
        }),
      ),
    );

    // Pin ONLY verified_work (idPinned); composer must auto-fill unassigned (.md) & domain_study!
    const composed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      model: STUB_MODEL,
      pinnedMaterialIds: [idPinned],
      synthesisScaleId: 'graft',
    });

    expect(composed.holisticPlan.synthesisScaleId).toBe('graft');
    expect(composed.holisticPlan.selectedMaterials.length).toBe(3);
    expect(composed.holisticPlan.selectedMaterials.some((m) => m.id === idUnassignedMd)).toBe(true);
    expect(composed.holisticPlan.selectedMaterials.some((m) => m.id === idIndustry)).toBe(true);
    expect(composed.holisticPlan.provenance?.length).toBeGreaterThanOrEqual(1);
    expect(composed.draft.overrides.agentSession?.snapshots.length).toBe(1);
    expect(composed.draft.overrides.agentSession?.messages.length).toBe(1);
    expect(composed.draft.overrides.agentSession?.pinnedMaterialIds).toEqual([idPinned]);
  });

  it('2. 多轮纯追问溯源支持查库工具调用且 100% 零改动右侧简历；qa_only 物理防改锁拦截越权 patch', async () => {
    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          externalId: 'mat-qa-1',
          title: 'AI Agent 工具护栏规范',
          category: 'AI资料',
          positioning: 'unassigned',
          summary: '定义 Agent 读写隔离与人工审批闸门。',
          contentSnippet: '将只读检索工具与写操作严格拆分，确保问询绝不触发误写。',
          domains: ['Agent', '护栏'],
          valueScore: 85,
        },
      ],
    });

    const job = await createJob(TEST_USER_ID, {
      company: '星辰大模型',
      title: 'Agent 产品经理',
      jd: '负责 Agent 工作流编排与工具安全护栏设计。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });
    const base = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });

    const beforeResume = await resumeRepository.findById(base.draft.resumeId);
    const beforeSectionsJson = JSON.stringify(beforeResume?.sections ?? []);
    const beforeRevision = base.draft.revision;

    // Step 1: Model invokes read_material_detail tool; Step 2: Model responds with respond_only
    mockStreamText
      .mockReturnValueOnce(
        stubTextStream(
          JSON.stringify({
            action: 'tool_call',
            tool: 'search_materials',
            args: { query: 'Agent 护栏' },
            reason: '查找库中 Agent 护栏资料',
          }),
          '用户追问选材依据，我先检索一下库内相关素材。',
        ),
      )
      .mockReturnValueOnce(
        stubTextStream(
          JSON.stringify({
            action: 'respond_only',
            replyMarkdown: '本版工作经历锁死了星河智联锚点；素材《AI Agent 工具护栏规范》可作为下一轮扩展项目的重要补充。',
            followUpSuggestions: ['按该资料新增一个 Agent 护栏项目'],
          }),
          '已检索到护栏素材，这是纯解释性回答，不动简历正文。',
        ),
      );

    const qaRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: base.draft.id,
      userMessage: '这一版用了哪些素材？理由是什么？库里还有Agent护栏资料吗？',
      chatMode: 'auto',
      model: STUB_MODEL,
    });

    expect(qaRes.mutatedResume).toBe(false);
    expect(qaRes.message.toolTraces?.some((t) => t.tool === 'search_materials')).toBe(true);
    expect(qaRes.draft.revision).toBe(beforeRevision);
    const afterQaResume = await resumeRepository.findById(base.draft.resumeId);
    expect(JSON.stringify(afterQaResume?.sections ?? [])).toBe(beforeSectionsJson);

    // Even if model mistakenly tries patch_resume while chatMode === 'qa_only', backend physically rejects mutation!
    mockStreamText.mockReturnValueOnce(
      stubTextStream(
        JSON.stringify({
          action: 'patch_resume',
          replyMarkdown: '擅自篡改内容。',
          patch: { summary: '被意外篡改的简介' },
        }),
      ),
    );

    const lockedQaRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: base.draft.id,
      userMessage: '再帮我确认下第 1 段理由',
      chatMode: 'qa_only',
      model: STUB_MODEL,
    });

    expect(lockedQaRes.mutatedResume).toBe(false);
    expect(lockedQaRes.draft.revision).toBe(beforeRevision);
    const afterLockedResume = await resumeRepository.findById(base.draft.resumeId);
    expect(JSON.stringify(afterLockedResume?.sections ?? [])).toBe(beforeSectionsJson);
    expect(lockedQaRes.draft.overrides.agentSession?.messages.length).toBeGreaterThanOrEqual(5);
  });

  it('3 & 4. 局部微调保留右侧手工直编与硬锚点 -> 生成 S2 快照 -> 一键回退至 S1 -> 定稿生成最终方案', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '未来出行科技',
      title: '平台产品经理',
      jd: '负责清分结算规则引擎与运营工作台建设。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    // Generate initial V1 draft cleanly
    const v1 = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });
    const s1Id = v1.draft.overrides.agentSession?.snapshots[0]?.id;
    expect(s1Id).toBeTruthy();

    // User manually edits `summary` in the right-hand inline editor
    const liveResume = await resumeRepository.findById(v1.draft.resumeId);
    const manualSections = (liveResume!.sections as ResumeSection[]).map((sec) =>
      sec.type === 'summary'
        ? { ...sec, content: { text: '候选人右侧手工精修的个人简介：深耕B端清分与平台治理。' } }
        : sec,
    );
    const savedManual = await saveEditorSections(
      TEST_USER_ID,
      v1.draft.resumeId,
      manualSections as unknown as RenderResumeSection[],
      v1.draft.revision,
    );
    expect(savedManual?.revision).toBeTruthy();

    // Now user asks Agent to update ONLY work anchor #0 and project #0 (leaving manual summary untouched!)
    mockStreamText.mockReturnValueOnce(
      stubTextStream(
        JSON.stringify({
          action: 'patch_resume',
          replyMarkdown: '已按要求结合清分场景升级第一段工作要点与项目一，完整保留你在右侧手工修改的个人简介与所有公司/学历硬锚点。',
          snapshotLabel: '强化清分项目经历',
          patch: {
            workUpdates: [
              {
                targetIndex: 0,
                anchorId: 'fact-work-h1',
                company: '假公司尝试篡改', // Hard-anchor guardrail must ignore this and keep 星河智联!
                bullets: [
                  '分账状态机落地：主导多端结算对账流程重构，建立差异自动拦截机制。',
                ],
              },
            ],
            projectUpdates: {
              mode: 'replace_index',
              targetIndex: 0,
              items: [
                {
                  header: '多方清分与结算工作台｜核心产品经理｜2025.01–2025.08',
                  bullets: [
                    '锁账防重设计：构建五段清分状态机，月度对账差错率控制在 0.05%[建议核填：0.05%]以内。',
                  ],
                },
              ],
            },
          },
          metricsToVerify: [
            {
              section: '项目经历',
              label: '多方清分与结算工作台',
              metricText: '0.05%',
              context: '参考数值，请核对',
              sourceType: 'ai_suggested',
            },
          ],
          followUpSuggestions: ['如满意即可确认生成最终方案'],
        }),
      ),
    );

    const patched = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: v1.draft.id,
      userMessage: '只把第一段工作经历和第一个项目改成清分结算方向，保留我的个人简介',
      chatMode: 'auto',
      model: STUB_MODEL,
      expectedRevision: savedManual!.revision,
    });

    expect(patched.mutatedResume).toBe(true);
    const patchedSections = patched.resume.sections as ResumeSection[];
    const patchedSummary = (patchedSections.find((s) => s.type === 'summary')?.content as SummaryContent)?.text;
    const patchedWork = (patchedSections.find((s) => s.type === 'work_experience')?.content as WorkExperienceContent)?.items ?? [];
    const patchedProjects = (patchedSections.find((s) => s.type === 'projects')?.content as ProjectsContent)?.items ?? [];

    // 1. User manual edit on right column is 100% preserved!
    expect(patchedSummary).toBe('候选人右侧手工精修的个人简介：深耕B端清分与平台治理。');
    // 2. Real employer hard-anchor (星河智联) is 100% locked despite mock payload company string!
    expect(patchedWork[0].company).toBe('星河智联');
    expect(patchedWork[0].position).toBe('产品经理');
    expect(patchedWork[0].highlights[0]).toContain('分账状态机落地');
    // 3. Project #0 updated cleanly & `[建议核填：...]` placeholder stripped + logged in metricsToVerify
    expect(patchedProjects[0].name).toBe('多方清分与结算工作台');
    expect(patchedProjects[0].highlights[0]).toContain('0.05%');
    expect(findMetricPlaceholders(patchedProjects[0].highlights[0])).toEqual([]);
    expect(patched.draft.overrides.holisticPlan?.metricsToVerify.some((m) => m.metricText === '0.05%')).toBe(true);
    expect(patched.message.previousSnapshotId).toBe(s1Id);
    expect(patched.draft.overrides.agentSession?.snapshots.length).toBe(2);

    // 4. 1-click rollback back to S1
    const rolled = await rollbackDraftToAgentSnapshot({
      userId: TEST_USER_ID,
      draftId: v1.draft.id,
      snapshotId: s1Id!,
      expectedRevision: patched.draft.revision,
    });
    expect(rolled.draft.overrides.agentSession?.activeSnapshotId).toBe(s1Id);
    const rolledResume = await resumeRepository.findById(v1.draft.resumeId);
    const rolledProjects = (
      (rolledResume?.sections as ResumeSection[]).find((s) => s.type === 'projects')?.content as ProjectsContent
    )?.items ?? [];
    expect(rolledProjects.some((p) => p.name === '多方清分与结算工作台')).toBe(false);

    // Roll forward to S2 again, then Finalize Draft into frozen FinalRecord
    const s2Id = patched.message.snapshotId!;
    const reApplied = await rollbackDraftToAgentSnapshot({
      userId: TEST_USER_ID,
      draftId: v1.draft.id,
      snapshotId: s2Id,
      expectedRevision: rolled.draft.revision,
    });
    expect(reApplied.draft.overrides.agentSession?.activeSnapshotId).toBe(s2Id);

    const finalized = await finalizeDraft(TEST_USER_ID, v1.draft.id, {
      confirmProvisional: true,
    });
    expect(finalized.id).toBeTruthy();
    expect(finalized.version).toBe(1);
    expect(finalized.pageCount).toBe(1);
    const finalSections = finalized.content.sections as ResumeSection[];
    const finalProjects = (finalSections.find((s) => s.type === 'projects')?.content as ProjectsContent)?.items ?? [];
    expect(finalProjects[0]?.name).toBe('多方清分与结算工作台');
  });
});
