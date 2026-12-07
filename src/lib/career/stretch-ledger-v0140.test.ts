import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0140-test-${process.pid}-${Date.now()}`);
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
import { buildInterviewSystemPrompt } from '@/lib/ai/interview-prompts';
import { adapter, db, dbReady } from '@/lib/db';
import { users, interviewRounds } from '@/lib/db/schema';
import { careerDiscoveredJobs, careerFinals, careerMasterRevisions } from '@/lib/db/schema-career';
import { createApplication, listApplications } from './applications';
import { generateJobGreeting } from './greeting';
import { scoreJobWithContext } from './matching/dimensions';
import { loadScoringContext } from './matching/evaluator';
import {
  importReferenceMaterials,
  listMaterialsLinkedToTarget,
  listReferenceMaterials,
  updateReferenceMaterial,
} from './materials';
import { extractRelevantMaterialSnippet, loadSelectedMaterials } from './optimizer/context';
import { stripMetricPlaceholders } from './optimizer/pm-rubric';
import { assembleRewritePrompt, resolveEffectivePromptPack } from './optimizer/prompts';
import { runFastOptimize } from './optimizer/runner';
import { verifyProposalHonesty } from './optimizer/verifier';
import {
  createJob,
  decideDraftProposal,
  finalizeDraft,
  generateDraft,
  generateDraftProposals,
  getDraft,
  PlaceholderBlockingError,
  ProvisionalConfirmationError,
  reviseDraft,
  startDraftInterview,
  startInterview,
} from './service';
import { exportBundle, restoreBundle } from './transfer';
import type { Fact } from './types';
import { getPresetInterviewer } from '@/lib/interview/interviewers';

const TEST_USER_ID = 'test-user-v0140';
const STUB_MODEL = { specificationVersion: 'v1', provider: 'mock', modelId: 'mock-model' } as unknown as LanguageModel;

const MASTER_GROUP = '星云智联科技｜产品经理（AI 应用）｜2025.03–至今';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-h1',
    section: '工作经历',
    group: MASTER_GROUP,
    block: MASTER_GROUP,
    kind: 'header',
    text: MASTER_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-b1',
    section: '工作经历',
    group: MASTER_GROUP,
    block: MASTER_GROUP,
    kind: 'bullet',
    text: '智能问答：参与员工政策问答机器人的意图整理与异常反馈登记。',
    tags: ['AI', '问答'],
    confirmed: true,
    delivery: 'pilot',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-b2',
    section: '工作经历',
    group: MASTER_GROUP,
    block: MASTER_GROUP,
    kind: 'bullet',
    text: '看板运营：梳理业务指标口径并与研发核对周报数据看板字段。',
    tags: ['数据看板', '指标口径'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L3' }],
  },
];

describe('v0.14.0 stretch ledger & dual-role materials pipeline', () => {
  let localMdPath = '';

  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    localMdPath = join(tempDir, 'demo-qa-deep-doc.md');
    const filler = '# 背景与组织架构\n' + '这是公司内网常规行政背景与跨部门会议纪要铺垫内容，用于测试不会死截前四百字。\n'.repeat(16);
    const targetSection =
      '\n# 异常兜底与规则引擎口径\n在拒答阈值与多轮澄清分支中，当置信度低于 0.72 时触发转人工闸门与黄金评测集 Badcase 回归清单，每日核对分母口径覆盖率与超时熔断日志。\n';
    writeFileSync(localMdPath, filler + targetSection, 'utf-8');

    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0140 tester',
        email: 'v0140@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    mockGenerateText.mockReset();
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0140 test',
    });
  });

  afterAll(() => {
    try {
      adapter.close();
    } catch {
      // ignore close errors
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it('1. 支持母简历经历组/要点与素材双向绑定、transfer 备份往返与本地文件相关性动态切片', async () => {
    const imported = await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: 'AI 问答异常兜底原档文档',
          sourceGroup: '公司项目沉淀',
          category: 'PRD',
          relPath: localMdPath,
          summary: '记录意图识别与人工转接边界。',
          contentSnippet: '仅前 50 字摘要',
          domains: ['AI问答', '规则引擎'],
        },
        {
          title: '高阶 RAG 黄金评测集蓝本',
          sourceGroup: '行业拆解',
          category: '蓝本',
          summary: '包含评测集、灰度实验与状态机方案。',
          contentSnippet: '行业标杆做法：转化率提升 48%，构建黄金评测集。',
          domains: ['RAG', '评测集'],
        },
      ],
    });

    expect(imported.imported + imported.updated).toBe(2);
    const pool = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const verifiedMat = pool.items.find((m) => m.title === 'AI 问答异常兜底原档文档')!;
    const blueprintMat = pool.items.find((m) => m.title === '高阶 RAG 黄金评测集蓝本')!;

    // Set dual-role positioning and bind verifiedMat to MASTER_GROUP and blueprintMat to fact-b1
    const updatedVerified = await updateReferenceMaterial(TEST_USER_ID, verifiedMat.id, {
      positioning: 'verified_work',
      linkedGroups: [MASTER_GROUP],
    });
    const updatedBlueprint = await updateReferenceMaterial(TEST_USER_ID, blueprintMat.id, {
      positioning: 'domain_study',
      linkedFactIds: ['fact-b1'],
    });
    expect(updatedVerified.linkedGroups).toEqual([MASTER_GROUP]);
    expect(updatedBlueprint.linkedFactIds).toEqual(['fact-b1']);

    // Recall by group + factId
    const recalled = await listMaterialsLinkedToTarget(TEST_USER_ID, {
      group: MASTER_GROUP,
      factId: 'fact-b1',
    });
    expect(recalled.map((m) => m.id)).toContain(verifiedMat.id);
    expect(recalled.map((m) => m.id)).toContain(blueprintMat.id);

    // Dynamic paragraph slicing pulls late high-relevance section instead of only first 420 chars
    const sliced = extractRelevantMaterialSnippet({
      relPath: localMdPath,
      currentSnippet: '仅前 50 字摘要',
      queryText: '置信度低于 0.72 拒答阈值 人工闸门 黄金评测集',
      maxChars: 1400,
    });
    expect(sliced).toContain('0.72');
    expect(sliced).toContain('黄金评测集');

    const autoLoaded = await loadSelectedMaterials(TEST_USER_ID, [], 6, {
      autoLinkGroup: MASTER_GROUP,
      autoLinkFactId: 'fact-b1',
      queryText: '异常兜底 规则引擎 黄金评测集',
    });
    expect(autoLoaded.length).toBeGreaterThanOrEqual(2);
    expect(autoLoaded.find((m) => m.id === verifiedMat.id)?.contentSnippet).toContain('转人工闸门');

    // Full transfer round-trip preserves linkedGroups & linkedFactIds
    const bundle = await exportBundle(TEST_USER_ID);
    const exportedVerified = bundle.referenceMaterials?.find((m) => m.title === verifiedMat.title);
    expect(exportedVerified?.linkedGroups).toEqual([MASTER_GROUP]);

    const restoreUser = `${TEST_USER_ID}-restored`;
    await db
      .insert(users)
      .values({ id: restoreUser, name: 'restored', email: 'restored-v0140@example.com', authType: 'local' })
      .onConflictDoNothing();
    await restoreBundle(restoreUser, bundle, { replace: true });
    const restoredPool = await listReferenceMaterials(restoreUser, { limit: 20 });
    expect(restoredPool.items.find((m) => m.title === verifiedMat.title)?.linkedGroups).toEqual([MASTER_GROUP]);
    expect(restoredPool.items.find((m) => m.title === blueprintMat.title)?.linkedFactIds).toEqual(['fact-b1']);
  });

  it('2. 三档润色力度 Prompt 策略差异、2/3 档不触发自动重试、3 档显式占位符防暗塞假数字', async () => {
    const pool = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const mats = await loadSelectedMaterials(
      TEST_USER_ID,
      pool.items.map((m) => m.id),
      6,
      { queryText: '意图整理 异常兜底 黄金评测集' },
    );
    const pack = await resolveEffectivePromptPack(TEST_USER_ID);

    const promptFaithful = assembleRewritePrompt({
      pack,
      targetFact: MASTER_FACTS[1],
      siblingBullets: [MASTER_FACTS[2].text],
      materials: mats,
      rewriteDepth: 'faithful',
    });
    const promptEnrich = assembleRewritePrompt({
      pack,
      targetFact: MASTER_FACTS[1],
      siblingBullets: [MASTER_FACTS[2].text],
      materials: mats,
      rewriteDepth: 'enrich',
    });
    const promptElevate = assembleRewritePrompt({
      pack,
      targetFact: MASTER_FACTS[1],
      siblingBullets: [MASTER_FACTS[2].text],
      materials: mats,
      rewriteDepth: 'elevate',
    });

    expect(promptFaithful).toContain('1档 · 原貌精修');
    expect(promptEnrich).toContain('2档 · 素材扩写');
    expect(promptElevate).toContain('3档 · 升维重构');
    expect(promptElevate).toContain('[建议核填量级: XX%]');
    expect(promptElevate).toContain('defenseTip');

    // Placeholder verification flags non-blocking warning in elevate mode
    const flags = verifyProposalHonesty({
      original: MASTER_FACTS[1].text,
      suggested: '设计问答拒答规则引擎与人工闸门，将拦截率提升至 [建议核填量级: XX%]。',
      personalFacts: MASTER_FACTS,
      materials: mats,
      rewriteDepth: 'elevate',
    });
    expect(flags.some((f) => f.code === 'placeholder_unfilled')).toBe(true);

    // Enrich / Elevate should NOT auto-retry on severe risk (single generateText call only)
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        text: '搭建规则引擎与黄金评测集闭环，实现问题识别率提升 [建议核填量级: XX%]，并建立人工兜底闸门。',
        reason: '嫁接蓝本黄金评测集与状态机机制',
        elaboratedPoints: ['嫁接黄金评测集回归机制', '待填指标：[建议核填量级: XX%]'],
        defenseTip: '真实项目中负责意图异常反馈登记，评测集回归流程参考《高阶 RAG 黄金评测集蓝本》，被问时重点讲兜底阈值规则。',
        interviewQuestion: '黄金评测集的坏例归因是如何分类与触发回归的？',
      }),
    });

    const out = await runFastOptimize({
      userId: TEST_USER_ID,
      model: STUB_MODEL,
      targetFact: MASTER_FACTS[1],
      allFacts: MASTER_FACTS,
      materialIds: mats.map((m) => m.id),
      rewriteDepth: 'elevate',
      autoRetryOnSevereRisk: true,
    });

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(out.retriedForRisk).toBe(false);
    expect(out.rewriteDepth).toBe('elevate');
    expect(out.elaboratedPoints?.length).toBeGreaterThan(0);
    expect(out.defenseTip).toContain('黄金评测集蓝本');
    expect(out.riskFlags.some((f) => f.code === 'placeholder_unfilled')).toBe(true);
  });

  it('3. 筛岗评分：母简历硬凭证分（resumeEvidenceScore）绝不因挂载蓝本虚高', async () => {
    const ctx = await loadScoringContext(TEST_USER_ID);
    const baseJob = {
      id: 'disc-1',
      platform: 'boss' as const,
      title: 'AI 产品经理',
      company: '测试公司',
      city: '深圳',
      salary: '25-40K',
      jd: '需要主导大模型 RAG 黄金评测集、规则引擎架构及转化率提升 48% 的经验。',
      requirements: [],
      matchScore: 42,
      matchBreakdown: [],
      filterReasons: [],
      highlights: ['有 AI 问答意图整理经验'],
      missingSkills: ['RAG', '黄金评测集'],
    };

    const scoreWithBlueprints = scoreJobWithContext(baseJob as never, ctx);
    const scoreWithoutMaterials = scoreJobWithContext(baseJob as never, { ...ctx, materials: [] });

    expect(scoreWithBlueprints.resumeEvidenceScore).toBe(42);
    expect(scoreWithoutMaterials.resumeEvidenceScore).toBe(42);
    expect(scoreWithBlueprints.resumeEvidenceScore).toBe(scoreWithoutMaterials.resumeEvidenceScore);
    expect(scoreWithBlueprints.potentialScore).toBeGreaterThanOrEqual(scoreWithoutMaterials.potentialScore);
  });

  it('4. 岗位精修、圆场账本、打招呼语去占位符、定稿拦截/放行快照与投递台账暴露 & 压力面注入', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '未来智能',
      title: '资深 AI 产品经理',
      jd: '1. 负责大模型问答规则引擎与异常兜底机制\n2. 建立黄金评测集持续提升准确率',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, { pages: 1, allowModel: false });
    expect(draft).toBeTruthy();

    const pool = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const blueprintMat = pool.items.find((m) => m.positioning === 'domain_study')!;

    // Mock LLM returning an elevate proposal with an unfilled metric placeholder
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        text: '重构问答规则引擎与人工兜底闸门，构建 Badcase 黄金评测集覆盖高频场景 [建议核填量级: 覆盖率XX%]。',
        reason: '结合蓝本补强架构与评测闭环',
        elaboratedPoints: ['嫁接黄金评测集闭环', '待补数字：[建议核填量级: 覆盖率XX%]'],
        defenseTip: '实际承担意图梳理与人工反馈闭环，对评测集触发阈值与人工转接状态机有完整思考口径。',
        interviewQuestion: '人工兜底闸门的置信度阈值是如何确定的？',
      }),
    });

    const propRes = await generateDraftProposals(
      TEST_USER_ID,
      draft!.id,
      {
        mode: 'single',
        factId: 'fact-b1',
        style: 'jd',
        rewriteDepth: 'elevate',
        materialIds: [blueprintMat.id],
      },
      STUB_MODEL,
    );
    const proposal = propRes.generated[0];
    expect(proposal.rewriteDepth).toBe('elevate');
    expect(proposal.defenseTip).toBeTruthy();

    // Accepting a proposal whose ONLY risk flag is placeholder_unfilled does NOT throw RISK_CONFIRM_REQUIRED
    const afterAccept = await decideDraftProposal(TEST_USER_ID, draft!.id, {
      proposalId: proposal.id,
      action: 'accept',
      expectedRevision: propRes.draft!.revision,
    });
    expect(afterAccept?.overrides.stretchLedger?.length).toBe(1);
    expect(afterAccept?.overrides.stretchLedger?.[0].depth).toBe('elevate');

    // Placeholder stripping utility works cleanly for greetings
    const stripped = stripMetricPlaceholders(
      '构建 Badcase 黄金评测集覆盖高频场景 [建议核填量级: 覆盖率XX%]，并完成规则兜底。',
    );
    expect(stripped).not.toContain('建议核填');
    expect(stripped).toContain('黄金评测集');

    // Greeting generation linked to this job strips placeholders automatically
    const discId = 'disc-greeting-test';
    await db
      .insert(careerDiscoveredJobs)
      .values({
        id: discId,
        userId: TEST_USER_ID,
        platform: 'boss',
        externalKey: 'ext-greeting-01',
        company: '未来智能',
        title: '资深 AI 产品经理',
        jd: '负责大模型问答规则引擎与黄金评测集',
        linkedJobId: job.id,
        status: 'shortlisted',
      })
      .onConflictDoNothing();
    mockGenerateText.mockResolvedValueOnce({
      text: '您好，我曾重构问答规则引擎 [建议核填量级: XX%] 并沉淀异常兜底流程，期待进一步交流。',
    });
    const greetingRes = await generateJobGreeting(TEST_USER_ID, discId, STUB_MODEL);
    expect(greetingRes.greeting).not.toContain('建议核填');

    // Finalize gate 1: Unfilled placeholder MUST block finalization with PLACEHOLDER_UNFILLED
    await expect(finalizeDraft(TEST_USER_ID, draft!.id, { confirmProvisional: false })).rejects.toThrow(
      PlaceholderBlockingError,
    );

    // User manually replaces placeholder in draft
    const fixedText = '重构问答规则引擎与人工兜底闸门，建立 Badcase 黄金评测集并在试点部门验证流程闭环。';
    const currentForEdit = await getDraft(TEST_USER_ID, draft!.id);
    const revised = await reviseDraft(
      TEST_USER_ID,
      draft!.id,
      { edits: { 'fact-b1': fixedText } },
      currentForEdit!.revision,
    );
    expect(revised?.overrides.stretchLedger?.[0].finalText).toBe(fixedText);

    // Finalize gate 2: Elevate item requires ProvisionalConfirmationError before confirmProvisional: true
    await expect(finalizeDraft(TEST_USER_ID, draft!.id, { confirmProvisional: false })).rejects.toThrow(
      ProvisionalConfirmationError,
    );

    // Finalize gate 3: Confirm & freeze stretchLedger snapshot
    const finalRes = await finalizeDraft(TEST_USER_ID, draft!.id, { confirmProvisional: true });
    expect(finalRes.id).toBeTruthy();

    const [finalRow] = await db.select().from(careerFinals).where(eq(careerFinals.id, finalRes.id));
    const frozenContent = finalRow.content as { stretchLedger?: Array<{ finalText: string; depth: string }> };
    expect(frozenContent.stretchLedger?.length).toBe(1);
    expect(frozenContent.stretchLedger?.[0].finalText).toBe(fixedText);
    expect(frozenContent.stretchLedger?.[0].depth).toBe('elevate');

    // ApplicationView exposes frozen stretchLedger from bound final
    const app = await createApplication(TEST_USER_ID, {
      jobId: job.id,
      finalId: finalRes.id,
      confirmAttachmentSent: true,
      status: 'attachment_sent',
    });
    expect(app.stretchLedger.length).toBe(1);
    expect(app.stretchLedger[0].defenseTip).toContain('人工转接状态机');
    const appList = await listApplications(TEST_USER_ID);
    expect(appList.items.find((i) => i.id === app.id)?.stretchLedger.length).toBe(1);

    // Anti-leak pressure mock interview injects stretchFocus from final & draft
    const interviewer = getPresetInterviewer('project_deep_dive', 'zh')!;
    const { sessionId: finalSessionId } = await startInterview(
      TEST_USER_ID,
      finalRes.id,
      [interviewer],
      undefined,
      { focusStretch: true },
    );
    const roundsFinal = await db
      .select()
      .from(interviewRounds)
      .where(eq(interviewRounds.sessionId, finalSessionId));
    const roundCfg = roundsFinal[0].interviewerConfig as { stretchFocus?: Array<{ original: string; finalText: string }> };
    expect(roundCfg.stretchFocus?.length).toBe(1);
    expect(roundCfg.stretchFocus?.[0].original).toBe(MASTER_FACTS[1].text);

    const sysPrompt = buildInterviewSystemPrompt({
      interviewer,
      jobDescription: job.jd,
      resumeContent: fixedText,
      maxQuestions: 6,
      locale: 'zh',
      stretchFocus: roundCfg.stretchFocus as never,
    });
    expect(sysPrompt).toContain('<targeted_stretch_pressure_interview>');
    expect(sysPrompt).toContain(MASTER_FACTS[1].text);
    expect(sysPrompt).toContain(fixedText);

    // Draft interview also carries active stretchFocus
    const { sessionId: draftSessionId } = await startDraftInterview(
      TEST_USER_ID,
      draft!.id,
      [interviewer],
      undefined,
      { focusStretch: true },
    );
    const roundsDraft = await db
      .select()
      .from(interviewRounds)
      .where(eq(interviewRounds.sessionId, draftSessionId));
    const draftRoundCfg = roundsDraft[0].interviewerConfig as { stretchFocus?: unknown[] };
    expect(draftRoundCfg.stretchFocus?.length).toBe(1);
  });
});
