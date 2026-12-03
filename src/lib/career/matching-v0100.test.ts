import { mkdtempSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/pdf/generate-pdf', () => ({
  generatePdf: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\n%mock')),
  renderPagePngs: vi.fn().mockResolvedValue([]),
  countPdfPages: vi.fn().mockReturnValue(1),
}));

vi.mock('./pdf', () => ({
  renderHtmlToPdf: vi.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4\n%mock'), pageCount: 1 }),
  measurePdfPages: vi.fn().mockResolvedValue(1),
  countPdfPages: vi.fn().mockReturnValue(1),
}));

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0100-test-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { eq } from 'drizzle-orm';
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  careerDrafts,
  careerMasterRevisions,
  careerReferenceMaterials,
  careerTargetDirections,
} from '@/lib/db/schema-career';
import { importDiscoveredJobs, listDiscoveredJobs, promoteDiscoveredJobToJob } from './discovery';
import { runAiSemanticReview } from './matching/evaluator';
import {
  deleteMatchLens,
  duplicateMatchLens,
  listMatchLenses,
  resetBuiltinMatchLens,
  upsertMatchLens,
} from './matching/lenses';
import { getCareerProfile, refineCareerProfileWithAI, saveCareerProfile } from './matching/profile';
import { exportBundle, restoreBundle } from './transfer';
import type { Fact, Overrides } from './types';

const TEST_USER = 'test-user-matching-v0100';
const RESTORE_USER = 'test-user-matching-restore-v0100';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-name',
    section: '基本信息',
    group: '姓名',
    block: '姓名',
    kind: 'field',
    text: '姓名：合成候选人甲',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成简历.md', location: '第 1 行' }],
  },
  {
    id: 'fact-header',
    section: '工作经历',
    group: '星河数科｜AI产品经理｜2022.03—2025.08',
    block: '星河数科｜AI产品经理｜2022.03—2025.08',
    kind: 'header',
    text: '星河数科｜AI产品经理｜2022.03—2025.08',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成简历.md', location: '第 3 行' }],
    entry: { org: '星河数科', title: 'AI产品经理', start: '2022.03', end: '2025.08', current: false },
  },
  {
    id: 'fact-agent',
    section: '工作经历',
    group: '星河数科｜AI产品经理｜2022.03—2025.08',
    block: '星河数科｜AI产品经理｜2022.03—2025.08',
    kind: 'bullet',
    text: '主导企业级 Agent 智能问数与 RAG 知识库工作台从 0 到 1 上线，构建 200 条评测集使检索准确率提升至 88%。',
    tags: ['AI产品', 'Agent', 'RAG', '评测集'],
    confirmed: true,
    delivery: 'live',
    numbers: ['200 条', '88%'],
    sources: [{ file: '合成简历.md', location: '第 4 行' }],
  },
  {
    id: 'fact-b2b',
    section: '工作经历',
    group: '星河数科｜AI产品经理｜2022.03—2025.08',
    block: '星河数科｜AI产品经理｜2022.03—2025.08',
    kind: 'bullet',
    text: '设计 B 端权限体系（RBAC）与工单清分规则引擎，日均处理 450 笔异常单据。',
    tags: ['B端', 'RBAC', '规则引擎'],
    confirmed: true,
    delivery: 'live',
    numbers: ['450 笔'],
    sources: [{ file: '合成简历.md', location: '第 5 行' }],
  },
];

describe('Career Profile, Pluggable Match Lenses & Visual Discovery v0.10.0', () => {
  let jobAgentId = '';
  let jobLifeId = '';

  beforeAll(async () => {
    await dbReady;
    const now = new Date();
    await db
      .insert(users)
      .values([
        {
          id: TEST_USER,
          email: 'test-v0100@example.com',
          name: 'Test V0100',
          authType: 'local',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: RESTORE_USER,
          email: 'restore-v0100@example.com',
          name: 'Restore V0100',
          authType: 'local',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .onConflictDoNothing();

    await db.insert(careerMasterRevisions).values({
      id: 'rev-v0100-1',
      userId: TEST_USER,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      sourceFiles: ['合成简历.md'],
      createdAt: now,
    });

    await db.insert(careerTargetDirections).values([
      {
        id: 'dir-ai-pm-v0100',
        userId: TEST_USER,
        key: 'ai_pm',
        name: 'AI产品经理',
        builtin: true,
        enabled: true,
        confirmed: true,
        focusKeywords: ['AI产品', 'Agent', '大模型', 'RAG', '评测集'],
        prioritySkills: ['Agent工作流', 'RAG评测'],
        pitchHint: '突出评测集与防幻觉规则',
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'dir-embodied-v0100',
        userId: TEST_USER,
        key: 'embodied_pm',
        name: '具身智能产品经理',
        builtin: true,
        enabled: true,
        confirmed: false,
        focusKeywords: ['具身智能', '机器人', '机械臂', 'Sim2Real'],
        prioritySkills: ['数字孪生', '运动控制'],
        pitchHint: '突出机器人本体链路',
        sortOrder: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const imported = await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: 'boss-agent-001',
          company: '云智实验室',
          title: '高级 AI Agent 产品经理',
          salary: '30-45K',
          city: '深圳',
          hrActive: '今日活跃',
          url: 'https://www.zhipin.com/job_detail/demo-agent-001.html',
          jd: '负责大模型 Agent 工作台与 RAG 知识库评测闭环，具备 B 端权限体系和规则引擎设计经验，熟悉 Sim2Real 数字孪生仿真更佳。',
        },
        {
          externalId: 'boss-life-002',
          company: '安居数智',
          title: '具身机器人仿真产品经理',
          salary: '40-55K',
          city: '上海',
          hrActive: '刚刚活跃',
          url: 'https://www.zhipin.com/job_detail/demo-robot-002.html',
          jd: '负责具身智能机械臂 Sim2Real 数字孪生仿真平台建设，要求双休远程混合办公，了解运动控制与强化学习评测。',
        },
      ],
    });
    jobAgentId = imported.items.find((i) => i.externalId === 'boss-agent-001')!.id;
    jobLifeId = imported.items.find((i) => i.externalId === 'boss-life-002')!.id;
  });

  afterAll(() => {
    try {
      adapter.close();
    } catch {
      // ignore
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('1. aggregates grounded career profile facts and refines without fabricating external materials', async () => {
    await saveCareerProfile(TEST_USER, {
      headline: 'AI Agent 与 B端产品经理（3年）',
      primaryDirectionKey: 'ai_pm',
      preferredCities: ['深圳'],
      targetSalaryMinK: 28,
      targetSalaryMaxK: 45,
      workModes: ['现场办公'],
      dealbreakers: ['外包'],
    });

    const profile = await getCareerProfile(TEST_USER);
    expect(profile.stored.headline).toBe('AI Agent 与 B端产品经理（3年）');
    expect(profile.stored.preferredCities).toEqual(['深圳']);
    expect(profile.snapshot.confirmedFactCount).toBe(MASTER_FACTS.length);
    expect(profile.snapshot.recentCompanies).toContain('星河数科');

    const refined = await refineCareerProfileWithAI(TEST_USER);
    expect(refined.mode).toBe('local');
    expect(refined.profile.stored.groundedFactIds.length).toBeGreaterThan(0);
    expect(refined.profile.stored.aiSummary).toContain('已确认事实');
  });

  it('2. manages 4 builtin lenses + custom CRUD and preserves profile & lenses in v3 bundle roundtrip', async () => {
    const initialLenses = await listMatchLenses(TEST_USER);
    expect(initialLenses.length).toBeGreaterThanOrEqual(4);
    expect(initialLenses.some((l) => l.name.includes('综合均衡') && l.isDefault)).toBe(true);

    const custom = await upsertMatchLens(TEST_USER, {
      name: 'AI冲刺专属视角',
      description: '强化方向和简历凭证',
      weights: { resume_evidence: 50, direction_fit: 30, material_potential: 10, preference_fit: 10 },
      directionBoost: ['ai_pm'],
    });
    expect(custom.isBuiltin).toBe(false);

    const dup = await duplicateMatchLens(TEST_USER, custom.id, 'AI冲刺副本');
    expect(dup.name).toBe('AI冲刺副本');

    const updatedBuiltin = await upsertMatchLens(TEST_USER, {
      id: initialLenses[0].id,
      weights: { resume_evidence: 90, direction_fit: 5, material_potential: 5, preference_fit: 0 },
    });
    expect(updatedBuiltin.weights.resume_evidence).toBe(90);

    const resetBuiltin = await resetBuiltinMatchLens(TEST_USER, initialLenses[0].id);
    expect(resetBuiltin.weights.resume_evidence).toBe(45);

    const bundle = await exportBundle(TEST_USER);
    expect(bundle.discoverySettings?.careerProfile).toBeDefined();
    expect((bundle.matchLenses ?? []).length).toBeGreaterThanOrEqual(6);

    const restoreRes = await restoreBundle(RESTORE_USER, bundle, { replace: true });
    expect(restoreRes.matchLenses).toBeGreaterThanOrEqual(6);
    const restoredProfile = await getCareerProfile(RESTORE_USER);
    expect(restoredProfile.stored.preferredCities).toEqual(['深圳']);

    await deleteMatchLens(TEST_USER, dup.id);
    await deleteMatchLens(TEST_USER, custom.id);
  });

  it('3. keeps material_potential strictly isolated from resumeEvidenceScore / matchScore', async () => {
    const beforeListing = await listDiscoveredJobs(TEST_USER);
    const beforeRobot = beforeListing.items.find((j) => j.id === jobLifeId)!;
    const baseResumeEvidence = beforeRobot.lensEvaluation!.resumeEvidenceScore;
    const baseMatchScore = beforeRobot.matchScore;
    const basePotential = beforeRobot.lensEvaluation!.potentialScore;

    // Insert high-relevance external reference material covering Sim2Real & 机械臂
    const now = new Date();
    await db.insert(careerReferenceMaterials).values({
      id: 'mat-sim2real-v0100',
      userId: TEST_USER,
      externalId: 'ext-sim2real',
      sourceGroup: 'company_research',
      category: '行业研报',
      title: '具身智能机械臂 Sim2Real 数字孪生仿真白皮书',
      summary: '深入解析机械臂运动控制、数字孪生仿真与强化学习评测链路',
      org: '开源行业研究',
      materialDate: '2026-01',
      pmTracks: ['具身智能'],
      domains: ['数字孪生', 'Sim2Real', '运动控制'],
      valueScore: 92,
      relPath: '',
      contentSnippet: '机械臂 Sim2Real 数字孪生',
      status: 'shortlisted',
      learningNotes: '重点看数字孪生评测指标',
      positioning: 'domain_study',
      linkedSkillId: null,
      linkedFactId: '',
      createdAt: now,
      updatedAt: now,
    });

    const afterListing = await listDiscoveredJobs(TEST_USER);
    const afterRobot = afterListing.items.find((j) => j.id === jobLifeId)!;

    // Potential score & recommendedMaterials increased, while confirmed resume evidence remained identical!
    expect(afterRobot.lensEvaluation!.potentialScore).toBeGreaterThan(basePotential);
    expect(afterRobot.lensEvaluation!.recommendedMaterials.some((m) => m.id === 'mat-sim2real-v0100')).toBe(true);
    expect(afterRobot.lensEvaluation!.resumeEvidenceScore).toBe(baseResumeEvidence);
    expect(afterRobot.matchScore).toBe(baseMatchScore);
  });

  it('4. re-ranks jobs across lenses and builds accurate visual summary & quadrant/direction filters', async () => {
    const lenses = await listMatchLenses(TEST_USER);
    const evidenceLens = lenses.find((l) => l.id.endsWith(':lens_evidence_first'))!;
    const salaryLens = lenses.find((l) => l.id.endsWith(':lens_salary_life'))!;

    const evidenceView = await listDiscoveredJobs(TEST_USER, { lensId: evidenceLens.id });
    expect(evidenceView.items[0].id).toBe(jobAgentId);
    expect(evidenceView.visualSummary?.total).toBe(2);
    expect(evidenceView.visualSummary?.points.length).toBe(2);
    expect(evidenceView.visualSummary?.byDirection.length).toBeGreaterThanOrEqual(2);

    // Custom salary lens favoring Shanghai + Sim2Real boosts jobLifeId composite score higher than under evidence-first
    const shanghaiSalaryLens = await upsertMatchLens(TEST_USER, {
      name: '上海高薪机器人冲刺',
      weights: { resume_evidence: 15, direction_fit: 20, material_potential: 25, preference_fit: 40 },
      directionBoost: ['embodied_pm'],
      preferenceOverrides: { minSalaryK: 38, preferredCities: ['上海'] },
    });
    const shanghaiView = await listDiscoveredJobs(TEST_USER, { lensId: shanghaiSalaryLens.id });
    const robotUnderEvidence = evidenceView.items.find((j) => j.id === jobLifeId)!.lensEvaluation!.compositeScore;
    const robotUnderShanghai = shanghaiView.items.find((j) => j.id === jobLifeId)!.lensEvaluation!.compositeScore;
    expect(robotUnderShanghai).toBeGreaterThan(robotUnderEvidence);
    expect(salaryLens.weights.preference_fit).toBe(40);

    // Direction filter test
    const aiOnly = await listDiscoveredJobs(TEST_USER, { directionKey: 'ai_pm' });
    expect(aiOnly.items.every((j) => j.lensEvaluation?.bestDirectionKey === 'ai_pm')).toBe(true);

    await deleteMatchLens(TEST_USER, shanghaiSalaryLens.id);
  });

  it('5. promotes discovered job to draft with initialContext (directionKey, promptPackId, materialIds)', async () => {
    const promoted = await promoteDiscoveredJobToJob(TEST_USER, jobLifeId, { createDraft: true });
    expect(promoted.draftId).toBeTruthy();

    const [draftRow] = await db
      .select({ overrides: careerDrafts.overrides })
      .from(careerDrafts)
      .where(eq(careerDrafts.id, promoted.draftId!))
      .limit(1);

    const overrides = draftRow?.overrides as Overrides | undefined;
    expect(overrides?.initialContext?.fromDiscoveredJobId).toBe(jobLifeId);
    expect(overrides?.initialContext?.promptPackId).toBeTruthy();
    expect(overrides?.initialContext?.materialIds).toContain('mat-sim2real-v0100');
  });

  it('6. runs and persists AI semantic review into sourceMeta.aiReview', async () => {
    const res = await runAiSemanticReview(TEST_USER, jobAgentId);
    expect(res.mode).toBe('local');
    expect(res.review.verdictLabel.length).toBeGreaterThan(0);

    const listing = await listDiscoveredJobs(TEST_USER);
    const updatedJob = listing.items.find((j) => j.id === jobAgentId)!;
    expect(updatedJob.lensEvaluation?.aiReview?.verdict).toBe(res.review.verdict);
    expect(updatedJob.lensEvaluation?.aiReview?.rationale).toBe(res.review.rationale);
  });
});
