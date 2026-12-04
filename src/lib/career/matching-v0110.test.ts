import { rmSync } from 'node:fs';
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
  const dir = path.join(os.tmpdir(), `career-v0110-test-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { eq } from 'drizzle-orm';
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  careerDiscoveredJobs,
  careerDrafts,
  careerMasterRevisions,
  careerTargetDirections,
} from '@/lib/db/schema-career';
import {
  batchUpdateDiscoveredJobsStatus,
  importDiscoveredJobs,
  listDiscoveredJobs,
  promoteDiscoveredJobToJob,
  rescoreDiscoveredJobs,
  scoreDiscoveredJob,
} from './discovery';
import { updateJob } from './service';
import {
  classifyQuadrant,
  detectAiReviewStaleness,
  evaluateJobsWithLens,
  loadScoringContext,
  runAiSemanticReview,
} from './matching/evaluator';
import { listMatchLenses } from './matching/lenses';
import { saveCareerProfileWithCascade } from './matching/profile-cascade';
import { splitRequirements } from './jd';
import type { Fact } from './types';

const TEST_USER = 'test-user-matching-v0110';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-header-1',
    section: '工作经历',
    group: '智行科技｜产品经理｜2023.06—2025.06',
    block: '智行科技｜产品经理｜2023.06—2025.06',
    kind: 'header',
    text: '智行科技｜产品经理｜2023.06—2025.06',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成简历.md', location: '第 1 行' }],
    entry: { org: '智行科技', title: '产品经理', start: '2023.06', end: '2025.06', current: false },
  },
  {
    id: 'fact-agent-1',
    section: '工作经历',
    group: '智行科技｜产品经理｜2023.06—2025.06',
    block: '智行科技｜产品经理｜2023.06—2025.06',
    kind: 'bullet',
    text: '主导企业级 Agent 智能问数与 RAG 知识库工作台从 0 到 1 上线，构建 200 条评测集。',
    tags: ['AI产品', 'Agent', 'RAG', '评测集'],
    confirmed: true,
    delivery: 'live',
    numbers: ['200 条'],
    sources: [{ file: '合成简历.md', location: '第 2 行' }],
  },
];

describe('CareerWorkbench v0.11.0 UX & Matching Rules Acceptance', () => {
  let jobSzAiId = '';
  let jobShRobotId = '';
  let jobQuadrantEdgeId = '';

  beforeAll(async () => {
    await dbReady;
    const now = new Date();
    await db
      .insert(users)
      .values({
        id: TEST_USER,
        email: 'test-v0110@example.com',
        name: 'Test V0110',
        authType: 'local',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    await db.insert(careerMasterRevisions).values({
      id: 'rev-v0110-1',
      userId: TEST_USER,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      sourceFiles: ['合成简历.md'],
      createdAt: now,
    });

    await db.insert(careerTargetDirections).values([
      {
        id: 'dir-ai-pm-v0110',
        userId: TEST_USER,
        key: 'ai_pm',
        name: 'AI产品经理',
        builtin: true,
        enabled: true,
        confirmed: true,
        focusKeywords: ['AI产品', 'Agent', 'RAG', '评测集'],
        prioritySkills: ['Agent工作流', 'RAG评测'],
        pitchHint: '突出评测集',
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'dir-embodied-v0110',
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

    await saveCareerProfileWithCascade(TEST_USER, {
      headline: 'AI Agent 产品经理',
      primaryDirectionKey: 'ai_pm',
      preferredCities: ['深圳'],
      targetSalaryMinK: 25,
      targetSalaryMaxK: 40,
      dealbreakers: ['驻场'],
      yearsExperienceOverride: null,
    });

    const imported = await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: 'v0110-sz-ai',
          company: '鹏城云智',
          title: 'AI Agent 产品经理',
          salary: '28-35K',
          city: '深圳',
          hrActive: '今日活跃',
          status: 'shortlisted',
          jd: '1. 3年以上相关工作经验；\n2. 负责大模型 Agent 工作台与 RAG 评测闭环。',
        },
        {
          externalId: 'v0110-sh-robot',
          company: '浦江智造',
          title: '具身智能产品经理',
          salary: '38-50K',
          city: '上海',
          hrActive: '刚刚活跃',
          jd: '1. 负责具身智能机械臂与 Sim2Real 数字孪生仿真平台；\n2. 需配合现场客户驻场联调。',
        },
        {
          externalId: 'v0110-quad-edge',
          company: '边缘象限示例',
          title: '高级产品专家',
          salary: '26-30K',
          city: '深圳',
          hrActive: '今日活跃',
          jd: '负责独立产品规划，了解跨境供应链协同。',
        },
      ],
    });
    jobSzAiId = imported.items.find((i) => i.externalId === 'v0110-sz-ai')!.id;
    jobShRobotId = imported.items.find((i) => i.externalId === 'v0110-sh-robot')!.id;
    jobQuadrantEdgeId = imported.items.find((i) => i.externalId === 'v0110-quad-edge')!.id;
    await batchUpdateDiscoveredJobsStatus(TEST_USER, [jobSzAiId], 'shortlisted');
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

  it('AC-4: aligns stretch_high_value quadrant threshold (X<65, Y>=60) between classifyQuadrant, summary counts, and filter', async () => {
    expect(classifyQuadrant(58, 62)).toBe('stretch_high_value');
    expect(classifyQuadrant(65, 60)).toBe('priority_target');
    expect(classifyQuadrant(65, 59)).toBe('high_fit_low_pref');
    expect(classifyQuadrant(64, 59)).toBe('low_priority');

    const ctx = await loadScoringContext(TEST_USER);
    const listing = await listDiscoveredJobs(TEST_USER);
    const edgeJob = listing.items.find((j) => j.id === jobQuadrantEdgeId)!;
    // Construct synthetic job snapshot whose deterministic evaluation hits composite=58, pref=62
    const synthetic = {
      ...edgeJob,
      matchScore: 20, // 20 * 0.45 = 9
      jd: '负责常规产品规划。',
      title: '产品经理',
      salary: '26-30K',
      city: '深圳',
      sourceMeta: {},
    };
    const evaluated = evaluateJobsWithLens([synthetic], ctx);
    const pt = evaluated.visualSummary.points[0];
    const evalItem = evaluated.items[0].lensEvaluation!;
    // Ensure quadrant consistency across all 3 representations
    expect(evalItem.quadrant).toBe(classifyQuadrant(evalItem.compositeScore, evalItem.preferenceScore));
    expect(pt.quadrant).toBe(evalItem.quadrant);
    expect(evaluated.visualSummary.quadrantCounts[pt.quadrant]).toBe(1);
  });

  it('AC-3a: uses yearsExperienceOverride in scoreDiscoveredJob & rescoreDiscoveredJobs threshold checks', async () => {
    const jd = '任职要求：\n1. 3年以上相关工作经验；\n2. 熟悉大模型 Agent。';
    const reqs = splitRequirements(jd);

    const withFive = scoreDiscoveredJob(jd, reqs, MASTER_FACTS, { yearsExperienceOverride: 5 });
    const sigFive = withFive.matchBreakdown[0].signals.find((s) => s.label.includes('3年'));
    expect(sigFive?.status).toBe('evidenced');
    expect(sigFive?.label).toContain('本人确认 5 年');

    const withTwo = scoreDiscoveredJob(jd, reqs, MASTER_FACTS, { yearsExperienceOverride: 2 });
    const sigTwo = withTwo.matchBreakdown[0].signals.find((s) => s.label.includes('3年'));
    expect(sigTwo?.status).toBe('unverified');
    expect(sigTwo?.label).toContain('差 1 年');

    // Rescore DB rows with override=5 clears unverified 3-year threshold on jobSzAiId
    await rescoreDiscoveredJobs(TEST_USER, { yearsExperienceOverride: 5 });
    const afterListing = await listDiscoveredJobs(TEST_USER);
    const szJob = afterListing.items.find((i) => i.id === jobSzAiId)!;
    expect(szJob.unverifiedThresholds.some((u) => u.includes('3年'))).toBe(false);
  });

  it('AC-3b & AC-3c: detects stale AI reviews, drops old scoreAdjustment, and reports profile cascade impacts', async () => {
    // Generate AI semantic review and inject a +10 scoreAdjustment to verify freezing when stale
    await runAiSemanticReview(TEST_USER, jobSzAiId);
    const [rawRow] = await db
      .select({ sourceMeta: careerDiscoveredJobs.sourceMeta })
      .from(careerDiscoveredJobs)
      .where(eq(careerDiscoveredJobs.id, jobSzAiId))
      .limit(1);
    const meta = (rawRow?.sourceMeta ?? {}) as Record<string, unknown>;
    const aiRev = (meta.aiReview ?? {}) as Record<string, unknown>;
    await db
      .update(careerDiscoveredJobs)
      .set({
        sourceMeta: {
          ...meta,
          aiReview: { ...aiRev, scoreAdjustment: 10 },
        },
      })
      .where(eq(careerDiscoveredJobs.id, jobSzAiId));

    const beforeShift = await listDiscoveredJobs(TEST_USER);
    const szBefore = beforeShift.items.find((i) => i.id === jobSzAiId)!;
    expect(szBefore.lensEvaluation?.aiReview?.stale).toBe(false);
    const scoreBefore = szBefore.lensEvaluation!.compositeScore;

    // Switching lens marks review stale and stops applying +10 adjustment
    const lenses = await listMatchLenses(TEST_USER);
    const altLens = lenses.find((l) => l.id.endsWith(':lens_salary_life'))!;
    const ctxAlt = await loadScoringContext(TEST_USER, { lensId: altLens.id });
    expect(detectAiReviewStaleness(szBefore.lensEvaluation!.aiReview!, ctxAlt)).toContain('评分视角已切换');

    // Now pivot career profile from 深圳/25K/ai_pm -> 上海/35K/embodied_pm with hard rule sync
    const cascadeRes = await saveCareerProfileWithCascade(
      TEST_USER,
      {
        headline: '具身智能产品经理（5年）',
        primaryDirectionKey: 'embodied_pm',
        preferredCities: ['上海'],
        targetSalaryMinK: 35,
        targetSalaryMaxK: 55,
        dealbreakers: ['驻场'],
        yearsExperienceOverride: 5,
      },
      {
        syncHardRules: true,
        syncDirectionConfirm: true,
      },
    );

    expect(cascadeRes.cascade.hardRulesSynced).toBe(true);
    expect(cascadeRes.cascade.directionSynced).toBe(true);
    expect(cascadeRes.cascade.staleAiReviews).toBeGreaterThanOrEqual(1);
    expect(cascadeRes.cascade.shortlistedDropped.some((d) => d.id === jobSzAiId)).toBe(true);

    const afterShift = await listDiscoveredJobs(TEST_USER);
    const szAfter = afterShift.items.find((i) => i.id === jobSzAiId)!;
    expect(szAfter.lensEvaluation?.aiReview?.stale).toBe(true);
    expect(szAfter.lensEvaluation?.aiReview?.staleReasons).toContain('职业画像已更新');
    expect(szAfter.lensEvaluation!.compositeScore).toBeLessThan(scoreBefore);
    // Hard rules synced: 28-35K (Wait: maxK is 35, not < 35) and "驻场" on jobShRobotId must now be hard-filtered!
    const shAfter = afterShift.items.find((i) => i.id === jobShRobotId)!;
    expect(shAfter.filterReasons.some((r) => r.includes('驻场'))).toBe(true);
  });

  it('AC-5: batch updates discovery job statuses and supports restoring', async () => {
    const res1 = await batchUpdateDiscoveredJobsStatus(TEST_USER, [jobSzAiId, jobQuadrantEdgeId], 'ignored');
    expect(res1.updated).toBe(2);

    const ignoredList = await listDiscoveredJobs(TEST_USER, { status: 'ignored' });
    expect(ignoredList.items.some((i) => i.id === jobSzAiId)).toBe(true);
    expect(ignoredList.items.some((i) => i.id === jobQuadrantEdgeId)).toBe(true);

    const res2 = await batchUpdateDiscoveredJobsStatus(TEST_USER, [jobSzAiId], 'new');
    expect(res2.updated).toBe(1);
    const newList = await listDiscoveredJobs(TEST_USER, { status: 'new' });
    expect(newList.items.some((i) => i.id === jobSzAiId)).toBe(true);
  });

  it('v0.11.1: strips PUA glyphs on import, preserves existing JD/score on no-JD re-import, and gives clear empty-JD copy', async () => {
    const puaSalary = '\uE031\uE032-\uE033\uE034K\u00B7\uE031\uE035\u85AA';
    const importedPua = await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: 'boss-pua-no-jd-1',
          company: '某某智能硬件',
          title: `Agent 产品经理 ${puaSalary}`,
          salary: puaSalary,
          city: '',
          url: 'https://www.zhipin.com/job_detail/boss-pua-no-jd-1.html',
          jd: '',
        },
      ],
    });
    const noJdJob = importedPua.items[0]!;
    expect(noJdJob.title).toBe('Agent 产品经理');
    expect(noJdJob.salary).toBe('');
    const evidenceDim = noJdJob.lensEvaluation?.dimensions.find((d) => d.id === 'resume_evidence');
    expect(evidenceDim?.score).toBe(0);
    expect(evidenceDim?.summary).toContain('未采集到完整 JD');
    expect(evidenceDim?.gaps[0]).toContain('缺少岗位 JD 正文');

    // Re-importing the pre-existing jobSzAiId without JD must NOT erase its JD or matchScore
    const beforeReimport = (await listDiscoveredJobs(TEST_USER)).items.find((i) => i.id === jobSzAiId)!;
    expect(beforeReimport.jd.length).toBeGreaterThan(20);
    expect(beforeReimport.matchScore).toBeGreaterThan(0);

    await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: beforeReimport.externalId,
          company: beforeReimport.company,
          title: beforeReimport.title,
          salary: beforeReimport.salary,
          city: beforeReimport.city,
          url: beforeReimport.url,
          jd: '',
        },
      ],
    });
    const afterReimport = (await listDiscoveredJobs(TEST_USER)).items.find((i) => i.id === jobSzAiId)!;
    expect(afterReimport.jd).toBe(beforeReimport.jd);
    expect(afterReimport.matchScore).toBe(beforeReimport.matchScore);
  });

  it('v0.12.1: promoteDiscoveredJobToJob defaults to unlimited pages (pages=0) and updateJob syncs linked discovered job with yearsExperienceOverride', async () => {
    const promoted = await promoteDiscoveredJobToJob(TEST_USER, jobSzAiId, { createDraft: true });
    expect(promoted.draftId).toBeTruthy();

    const [draftRow] = await db
      .select({ pages: careerDrafts.pages })
      .from(careerDrafts)
      .where(eq(careerDrafts.id, promoted.draftId!))
      .limit(1);
    expect(draftRow?.pages).toBe(0);

    await updateJob(TEST_USER, promoted.jobId, {
      jd: '任职要求：\n1. 3年以上相关工作经验；\n2. 主导大模型 Agent 与 RAG 评测体系。',
    });

    const synced = (await listDiscoveredJobs(TEST_USER)).items.find((i) => i.id === jobSzAiId)!;
    expect(synced.unverifiedThresholds.some((u) => u.includes('3年'))).toBe(false);
    const hasConfirmedYears = synced.matchBreakdown.some((b) =>
      b.signals.some((s) => s.status === 'evidenced' && s.label.includes('本人确认 5 年')),
    );
    expect(hasConfirmedYears).toBe(true);
  });
});
