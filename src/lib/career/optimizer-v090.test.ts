import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v090-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

const mockGenerateText = vi.hoisted(() => vi.fn());

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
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
import { interviewReportSchema, normalizeInterviewReport } from '@/lib/ai/interview-report-schema';
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerMasterRevisions } from '@/lib/db/schema-career';
import { importReferenceMaterials, listReferenceMaterials, updateReferenceMaterial } from './materials';
import { prepareInvestigationContext } from './optimizer/context';
import {
  importPromptPacks,
  listPromptPacks,
  upsertPromptPack,
} from './optimizer/prompts';
import { runFastOptimize } from './optimizer/runner';
import { verifyProposalHonesty } from './optimizer/verifier';
import {
  createJob,
  generateDraft,
  getMaster,
  investigateDraftRequirement,
} from './service';
import { exportBundle, restoreBundle } from './transfer';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-optimizer-v090';
const STUB_MODEL = { specificationVersion: 'v1', provider: 'mock', modelId: 'mock-model' } as unknown as LanguageModel;

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-header-1',
    section: '工作经历',
    group: '星河物流科技｜产品专员｜2024.06–至今',
    block: '星河物流科技｜产品专员｜2024.06–至今',
    kind: 'header',
    text: '星河物流科技｜产品专员｜2024.06–至今',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: '第 1 行' }],
  },
  {
    id: 'fact-billing-check',
    section: '工作经历',
    group: '星河物流科技｜产品专员｜2024.06–至今',
    block: '星河物流科技｜产品专员｜2024.06–至今',
    kind: 'bullet',
    text: '核对供应商结算差异，整理清单交财务复核。',
    tags: ['结算'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: '第 2 行' }],
  },
  {
    id: 'fact-omitted-dispute',
    section: '项目经历',
    group: '早年仓储系统升级专项',
    block: '早年仓储系统升级专项',
    kind: 'header',
    text: '早年仓储系统升级专项',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'old.md', location: '第 1 行' }],
  },
  {
    id: 'fact-omitted-bullet',
    section: '项目经历',
    group: '早年仓储系统升级专项',
    block: '早年仓储系统升级专项',
    kind: 'bullet',
    text: '参与梳理 3 笔争议订单的验收用例并提交测试排期。',
    tags: ['验收'],
    confirmed: true,
    delivery: 'pilot',
    numbers: ['3 笔'],
    sources: [{ file: 'old.md', location: '第 2 行' }],
  },
  {
    id: 'fact-summary',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '2 年 B 端供应链系统产品经验，熟悉仓储履约与结算核对流程。',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: ['2 年'],
    sources: [{ file: 'master.md', location: '第 3 行' }],
  },
];

describe('v0.9.0 AI Optimizer, Prompt Center & Interview Fixes', () => {
  let extStudyMatId = '';

  beforeAll(async () => {
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'Test V090 User',
        email: 'v090@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();

    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    await db.insert(careerMasterRevisions).values({
      id: 'rev-v090-1',
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: '测试母简历初始化',
    });

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          externalId: 'mat-billing-study',
          sourceGroup: '行业资料',
          category: '计费结算专题',
          title: '第三方物流计费规则与争议订单验收实践',
          summary: '拆解三类计费异常规则与争议订单验收用例，某标杆项目上线后结算异常率下降 30%。',
          domains: ['计费规则', '争议订单', '验收用例'],
          pmTracks: ['B端软件'],
          valueScore: 88,
        },
      ],
    });
    const mats = await listReferenceMaterials(TEST_USER_ID);
    extStudyMatId = mats.items[0].id;
    await updateReferenceMaterial(TEST_USER_ID, extStudyMatId, {
      positioning: 'domain_study',
      status: 'shortlisted',
    });
  });

  beforeEach(() => {
    mockGenerateText.mockReset();
  });

  afterAll(async () => {
    await adapter.close();
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  });

  it('1. 外部指标防偷渡：非本人参考素材的 30% 触发 external_metric_leak 并自动纠偏回炉 1 次', async () => {
    // First call leaks 30% from domain_study material; auto-retry strips 30% and stays faithful
    mockGenerateText
      .mockResolvedValueOnce({
        text: JSON.stringify({
          text: '核对供应商结算差异并优化计费规则，使结算异常率下降 30%。',
          reason: '补充了计费异常率指标',
          interviewQuestion: '异常率下降 30% 是怎么统计的？',
          claims: [
            {
              text: '核对供应商结算差异',
              actor: 'candidate',
              evidenceRefs: [
                { sourceKind: 'master_fact', sourceId: 'fact-billing-check', label: '星河物流科技', excerpt: '核对供应商结算差异' },
              ],
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          text: '核对供应商结算差异并按类别整理差异清单，提交财务复核闭环校验。',
          reason: '去掉外部指标，仅保留本人核对与清单交付事实',
          interviewQuestion: '差异清单交财务后主要核对哪些字段？',
          claims: [
            {
              text: '核对供应商结算差异并整理清单交财务复核',
              actor: 'candidate',
              evidenceRefs: [
                { sourceKind: 'master_fact', sourceId: 'fact-billing-check', label: '星河物流科技', excerpt: '核对供应商结算差异' },
              ],
            },
          ],
        }),
      });

    const result = await runFastOptimize({
      userId: TEST_USER_ID,
      model: STUB_MODEL,
      targetFact: MASTER_FACTS[1],
      allFacts: MASTER_FACTS,
      materialIds: [extStudyMatId],
      autoRetryOnSevereRisk: true,
    });

    expect(mockGenerateText).toHaveBeenCalledTimes(2);
    expect(result.retriedForRisk).toBe(true);
    expect(result.suggested).not.toContain('30%');
    expect(result.riskFlags.some((f) => f.code === 'external_metric_leak')).toBe(false);
    expect(result.usedMaterials[0]?.id).toBe(extStudyMatId);
  });

  it('2. 主张出处白名单验真：编造 sourceId 或仅用外部素材背书个人主张时检出 ungrounded_claim & external_metric_leak', () => {
    const flags = verifyProposalHonesty({
      original: '参与核对供应商结算差异，协助整理清单交财务复核。',
      suggested: '主导重构计费规则引擎，使结算异常率下降 30%。',
      personalFacts: [MASTER_FACTS[1]],
      materials: [
        {
          id: extStudyMatId,
          title: '第三方物流计费规则与争议订单验收实践',
          category: '专题',
          sourceGroup: '行业资料',
          positioning: 'domain_study',
          permissionLabel: '专题拆解',
          summary: '某标杆项目上线后结算异常率下降 30%。',
          learningNotes: '',
          contentSnippet: '',
          domains: ['计费规则'],
        },
      ],
      claims: [
        {
          text: '主导重构计费规则引擎并使异常率下降 30%',
          actor: 'candidate',
          evidenceRefs: [
            {
              sourceKind: 'reference_material',
              sourceId: extStudyMatId,
              label: '行业专题',
              excerpt: '结算异常率下降 30%',
            },
            {
              sourceKind: 'master_fact',
              sourceId: 'non-existent-id',
              label: '伪造来源',
              excerpt: '不存在的原文',
            },
          ],
        },
      ],
    });

    const codes = flags.map((f) => f.code);
    expect(codes).toContain('external_metric_leak');
    expect(codes).toContain('ungrounded_claim');
    expect(codes).toContain('role_upgraded');
  });

  it('3. 案例术语反查漏选经历：JD 写“计费规则”，能从公司素材术语反查出未入选旧项目“争议订单/验收用例”', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '测试供应链公司',
      title: 'B端计费产品经理',
      jd: '岗位职责：\n1. 负责梳理计费规则，推动对账体系优化。',
    });

    const { draft } = await generateDraft(TEST_USER_ID, job.id, { pages: 1, allowModel: false });
    const req = job.requirements[0];

    const prep = await prepareInvestigationContext(TEST_USER_ID, draft, req, {
      masterFacts: MASTER_FACTS,
    });

    expect(prep.materialCandidates.some((m) => m.id === extStudyMatId)).toBe(true);
    expect(prep.expandedTerms).toEqual(expect.arrayContaining(['计费规则', '争议订单', '验收用例']));
    const omittedHit = prep.personalCandidates.find((c) => c.factId === 'fact-omitted-bullet');
    expect(omittedHit).toBeDefined();
    expect(omittedHit?.matchedBy).toBe('material_term_expansion');
  });

  it('4. 单点追问与落盘隔离：draft_only 不改母简历 revision，saved_to_master 写入母简历并跨岗可检索', async () => {
    const jobA = await createJob(TEST_USER_ID, {
      company: '岗位A物流',
      title: '结算产品经理',
      jd: '硬性要求：\n1. 负责制定供应商结算争议订单验收规则。',
    });
    const { draft: draftA } = await generateDraft(TEST_USER_ID, jobA.id, { pages: 1, allowModel: false });
    const reqA = jobA.requirements[0];
    const revBefore = (await getMaster(TEST_USER_ID))!.revision;

    // Step 2 returns needs_clarify
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        decision: 'needs_clarify',
        targetFactId: 'fact-billing-check',
        note: '原句只证明核对与交财务清单，未说明是否参与验收规则整理',
        question: '提交财务复核清单后，争议订单的验收步骤你具体承担了哪一步？',
        questionGroup: '星河物流科技｜产品专员｜2024.06–至今',
        questionReason: '决定是否能写入验收用例交付物',
        suggestedMetrics: ['争议订单处理量', '验收覆盖率'],
      }),
    });

    const askRes = await investigateDraftRequirement(
      TEST_USER_ID,
      draftA.id,
      { phase: 'run', requirementId: reqA.id },
      STUB_MODEL,
    );
    expect(askRes.outcome?.status).toBe('needs_clarify');

    // Answer with draft_only -> master revision stays unchanged
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        text: '核对供应商结算差异并整理清单交财务复核，同时协助整理 2 笔争议订单核对项。',
        reason: '结合本轮追问补充协助整理核对项事实',
        interviewQuestion: '那 2 笔争议订单具体卡在什么字段？',
        claims: [
          {
            text: '核对供应商结算差异',
            actor: 'candidate',
            evidenceRefs: [
              { sourceKind: 'master_fact', sourceId: 'fact-billing-check', label: '母简历', excerpt: '核对供应商结算差异' },
            ],
          },
        ],
      }),
    });

    const draftOnlyRes = await investigateDraftRequirement(
      TEST_USER_ID,
      draftA.id,
      {
        phase: 'answer',
        requirementId: reqA.id,
        targetFactId: 'fact-billing-check',
        clarificationGroup: '星河物流科技｜产品专员｜2024.06–至今',
        clarificationQuestion: '争议订单你做了哪一步？',
        clarificationAnswer: '协助整理了 2 笔争议订单核对项',
        clarificationScope: 'draft_only',
      },
      STUB_MODEL,
    );
    expect(draftOnlyRes.outcome?.status).toBe('proposal');
    expect((await getMaster(TEST_USER_ID))!.revision).toBe(revBefore);

    // Answer with saved_to_master -> master revision increments & visible to job B
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        text: '核对供应商结算差异交财务复核，并独立将 4 笔争议订单整理为验收用例。',
        reason: '依据新确认存入母简历的事实生成主张级提案',
        interviewQuestion: '这 4 笔验收用例如何覆盖后续月结？',
        claims: [
          {
            text: '核对供应商结算差异交财务复核',
            actor: 'candidate',
            evidenceRefs: [
              { sourceKind: 'master_fact', sourceId: 'fact-billing-check', label: '母简历', excerpt: '核对供应商结算差异' },
            ],
          },
        ],
      }),
    });

    const savedRes = await investigateDraftRequirement(
      TEST_USER_ID,
      draftA.id,
      {
        phase: 'answer',
        requirementId: reqA.id,
        targetFactId: 'fact-billing-check',
        clarificationGroup: '星河物流科技｜产品专员｜2024.06–至今',
        clarificationQuestion: '验收环节具体做了什么？',
        clarificationAnswer: '我将 4 笔争议订单整理为验收用例供测试执行。',
        clarificationScope: 'saved_to_master',
      },
      STUB_MODEL,
    );
    expect(savedRes.nextMasterRevision).toBe(revBefore + 1);
    const updatedMaster = await getMaster(TEST_USER_ID);
    expect((updatedMaster?.facts as Fact[]).some((f) => f.text.includes('4 笔争议订单整理为验收用例'))).toBe(true);
  });

  it('5. 纯参考留缺口 + 提示词包 CRUD/旧风格迁移 + v3 全量备份往返还原', async () => {
    // Gap returned when model judges personal evidence insufficient
    const jobGap = await createJob(TEST_USER_ID, {
      company: '大模型公司',
      title: 'RAG 算法产品经理',
      jd: '硬性要求：\n1. 主导过千亿参数大模型 Pre-training 预训练调优。',
    });
    const { draft: draftGap } = await generateDraft(TEST_USER_ID, jobGap.id, { pages: 1, allowModel: false });
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        decision: 'gap',
        note: '个人库仅含供应链结算与仓储经历，无大模型预训练依据',
        missingConcepts: ['大模型预训练'],
      }),
    });
    const gapRes = await investigateDraftRequirement(
      TEST_USER_ID,
      draftGap.id,
      { phase: 'run', requirementId: jobGap.requirements[0].id },
      STUB_MODEL,
    );
    expect(gapRes.outcome?.status).toBe('gap');

    // Prompt packs builtin seeding + legacy custom style migration
    const builtinList = await listPromptPacks(TEST_USER_ID);
    expect(builtinList.length).toBe(6);
    const migrated = await importPromptPacks(TEST_USER_ID, [
      { id: 'legacy-1', label: '旧版供应链紧凑风', instruction: '保留小标题，控制在 70 字内' },
    ]);
    expect(migrated.imported.length).toBe(1);
    expect(migrated.imported[0].stages.rewrite).toContain('70 字内');

    await upsertPromptPack(TEST_USER_ID, {
      name: '我的定制方案',
      stages: { rewrite: '突出规则抽象' },
      isDefault: true,
    });

    const exported = await exportBundle(TEST_USER_ID);
    expect(exported.promptPacks?.some((p) => p.name === '我的定制方案')).toBe(true);

    const restored = await restoreBundle(TEST_USER_ID, exported, { scope: 'all', replace: true });
    expect(restored.promptPacks).toBe(exported.promptPacks?.length);
    const afterRestorePacks = await listPromptPacks(TEST_USER_ID);
    expect(afterRestorePacks.some((p) => p.name === '我的定制方案' && p.isDefault)).toBe(true);
  });

  it('6. 面试 2 个 Bug 回归：报告缺分返回 null + insufficient_evidence；聊天路由优先读 resumeSnapshot', () => {
    const parsed = interviewReportSchema.parse({
      dimensionScores: [{ dimension: '业务理解', score: 80 }],
      roundEvaluations: [
        {
          roundId: 'r1',
          interviewerType: 'pm',
          interviewerName: '业务面试官',
          feedback: '回答过少',
          questions: [
            { question: '请介绍项目背景', answerSummary: '未展开', skipped: false },
            { question: '请讲难点', answerSummary: '', skipped: true },
          ],
        },
      ],
      overallFeedback: '证据不足',
      improvementPlan: [],
    });
    const normalized = normalizeInterviewReport(parsed);

    expect(normalized.overallScore).toBeNull();
    expect(normalized.overallScoreStatus).toBe('insufficient_evidence');
    expect(normalized.roundEvaluations[0].score).toBeNull();
    expect(normalized.roundEvaluations[0].scoreStatus).toBe('insufficient_evidence');
    expect(normalized.roundEvaluations[0].questions[0].score).toBeNull();
    expect(normalized.roundEvaluations[0].questions[0].scoreStatus).toBe('insufficient_evidence');
    expect(normalized.roundEvaluations[0].questions[1].scoreStatus).toBe('skipped');

    const chatRouteSrc = readFileSync(
      join(process.cwd(), 'src/app/api/interview/[id]/chat/route.ts'),
      'utf-8',
    );
    expect(chatRouteSrc).toContain('if (session.resumeSnapshot)');
    expect(chatRouteSrc).not.toContain('if (session.careerFinalId && session.resumeSnapshot)');
  });
});
