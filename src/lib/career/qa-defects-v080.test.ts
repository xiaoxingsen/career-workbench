import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-qa-v080-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

vi.mock('@/lib/pdf/generate-pdf', () => ({
  generatePdf: vi.fn(async () => Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')),
}));
vi.mock('./pdf', () => ({
  countPdfPages: vi.fn(async () => 1),
}));
vi.mock('@/app/api/resume/[id]/export/docx', () => ({
  generateDocxBuffer: vi.fn(async () => Buffer.from('PK\x03\x04mock-docx')),
}));
vi.mock('@/app/api/resume/[id]/export/builders', () => ({
  generateHtml: vi.fn(async () => '<html><body>mock</body></html>'),
}));

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  careerApplications,
  careerDiscoveredJobs,
  careerFinals,
  careerJobs,
  careerMasterRevisions,
  careerReferenceMaterials,
} from '@/lib/db/schema-career';
import { eq } from 'drizzle-orm';
import { buildDeliveryScript } from '../../../electron/main/discovery/delivery-scripts';
import { createApplication, listApplications, updateApplication } from './applications';
import { enqueueDeliveryTasks, recordDeliveryOutcome } from './delivery';
import {
  importDiscoveredJobs,
  listDiscoveredJobs,
  markDiscoveredJobApplied,
  promoteDiscoveredJobToJob,
  rescoreDiscoveredJobs,
  saveDiscoverySettings,
  scoreDiscoveredJob,
  updateDiscoveredJob,
} from './discovery';
import { splitRequirements } from './jd';
import {
  createSingleMaterial,
  listReferenceMaterials,
  listTargetDirections,
  updateReferenceMaterial,
  upsertTargetDirection,
} from './materials';
import {
  appendParagraph,
  createJob,
  finalizeDraft,
  generateDraft,
  getJob,
  listJobs,
  updateJob,
} from './service';
import { exportBundle, getWorkbenchCounts, readBundle, restoreBundle, summarizeBundle } from './transfer';
import type { Fact } from './types';

const SRC_USER = 'qa-v080-src-user';
const RESTORE_USER = 'qa-v080-empty-user';
const P1_USER = 'qa-v080-p1-user';

beforeAll(async () => {
  await dbReady;
  for (const id of [SRC_USER, RESTORE_USER, P1_USER]) {
    await db
      .insert(users)
      .values({
        id,
        name: id,
        email: `${id}@example.invalid`,
        authType: 'local',
      })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  await adapter.close();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore Windows cleanup race
  }
});

describe('QA v0.8.0 regression suite for all 7 defects', () => {
  it('[P0-1] full backup includes discovered jobs, bookmarks, discovery settings, delivery queue, custom directions and reference materials, restoring with exact counts and preserved links', async () => {
    await db.insert(careerMasterRevisions).values({
      id: crypto.randomUUID(),
      userId: SRC_USER,
      revision: 1,
      facts: [
        {
          id: 'fact-sql-1',
          section: '工作经历',
          group: '示例企业｜产品经理｜2024.01—2025.06',
          block: '示例企业｜产品经理｜2024.01—2025.06',
          kind: 'bullet',
          text: '负责仓储与订单数据看板，熟练使用 SQL 完成日常对账。',
          tags: ['SQL'],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: '测试母稿.md', location: '第 1 行' }],
        } satisfies Fact,
      ],
      conflicts: [],
      note: '初始化母稿',
    });

    await saveDiscoverySettings(SRC_USER, {
      companyBlacklist: ['黑名单甲'],
      keywordBlacklist: ['外包'],
      minSalaryK: 20,
    });

    const imp = await importDiscoveredJobs(SRC_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          company: '云仓科技',
          title: '仓储系统产品经理',
          salary: '25-35K',
          url: 'https://www.zhipin.com/job_detail/qa-p01-a.html',
          jd: '任职要求\n1. 熟练使用 SQL 与仓储流程设计。',
        },
        {
          company: '星图智能',
          title: 'AI 产品经理',
          salary: '28-40K',
          url: 'https://www.zhipin.com/job_detail/qa-p01-b.html',
          jd: '任职要求\n1. 熟悉智能客服。',
        },
      ],
    });
    const jobA = imp.items.find((i) => i.company === '云仓科技')!;
    const jobB = imp.items.find((i) => i.company === '星图智能')!;

    await updateDiscoveredJob(SRC_USER, jobA.id, { status: 'shortlisted' });
    const promotedB = await promoteDiscoveredJobToJob(SRC_USER, jobB.id, { createDraft: true });
    expect(promotedB.draftId).toBeTruthy();

    await enqueueDeliveryTasks(SRC_USER, { discoveredJobIds: [jobA.id], mode: 'dry_run' });

    const customDir = await upsertTargetDirection(SRC_USER, {
      name: '仓储物流自动化 PM',
      focusKeywords: ['WMS', '仓储调度'],
      prioritySkills: ['SQL', 'WMS'],
      pitchHint: '突出仓储核对规则与系统上线',
    });
    expect(customDir.builtin).toBe(false);

    const matCreated = await createSingleMaterial(SRC_USER, {
      externalId: 'mat-qa-01',
      title: '仓储异常监控复盘案例',
      category: '案例素材',
      org: '内部参考',
    });
    const mat = await updateReferenceMaterial(SRC_USER, matCreated.id, {
      status: 'shortlisted',
      positioning: 'domain_study',
      learningNotes: '重点看异常预警逻辑',
    });
    await db
      .update(careerReferenceMaterials)
      .set({ linkedFactId: 'fact-sql-1' })
      .where(eq(careerReferenceMaterials.id, mat.id));

    const bundle = await exportBundle(SRC_USER);
    const exportedCounts = summarizeBundle(bundle);
    expect(exportedCounts.discoveredJobs).toBe(2);
    expect(exportedCounts.shortlistedJobs).toBe(1);
    expect(exportedCounts.deliveryQueue).toBe(1);
    expect(exportedCounts.customDirections).toBe(1);
    expect(exportedCounts.referenceMaterials).toBe(1);
    expect(exportedCounts.hasDiscoverySettings).toBe(true);

    // Restore into a completely empty user DB
    const parsed = readBundle(bundle);
    expect(parsed.kind).toBe('bundle');
    const restored = await restoreBundle(RESTORE_USER, bundle, { scope: 'all', replace: false });
    expect(restored.discoveredJobs).toBe(2);
    expect(restored.shortlistedJobs).toBe(1);
    expect(restored.deliveryQueue).toBe(1);
    expect(restored.customDirections).toBe(1);
    expect(restored.referenceMaterials).toBe(1);
    expect(restored.hasDiscoverySettings).toBe(true);

    const afterCounts = await getWorkbenchCounts(RESTORE_USER);
    expect(afterCounts).toEqual(exportedCounts);

    const restoredDiscovery = await listDiscoveredJobs(RESTORE_USER);
    const restoredA = restoredDiscovery.items.find((i) => i.company === '云仓科技')!;
    const restoredB = restoredDiscovery.items.find((i) => i.company === '星图智能')!;
    expect(restoredA.status).toBe('shortlisted');
    expect(restoredB.linkedJobId).toBeTruthy();

    const restoredMaterials = await listReferenceMaterials(RESTORE_USER);
    const restoredDirections = await listTargetDirections(RESTORE_USER);
    expect(restoredMaterials.items).toHaveLength(1);
    expect(restoredMaterials.items[0]?.id).not.toBe(mat.id);
    expect(restoredMaterials.items[0]?.linkedFactId).toBe('fact-sql-1');
    expect(restoredMaterials.items[0]?.learningNotes).toBe('重点看异常预警逻辑');
    expect(restoredDirections.some((d) => !d.builtin && d.name === '仓储物流自动化 PM')).toBe(true);
  });

  it('[P0-2] application ledger distinguishes greeted / platform_resume / attachment_sent / closed, never backdates closed abandoned jobs, and never auto-binds finals', async () => {
    await db.insert(careerMasterRevisions).values({
      id: crypto.randomUUID(),
      userId: P1_USER,
      revision: 1,
      facts: [
        {
          id: 'p1-hdr',
          section: '工作经历',
          group: '启航科技｜产品经理｜2024.06—2025.06',
          block: '启航科技｜产品经理｜2024.06—2025.06',
          kind: 'header',
          text: '启航科技｜产品经理｜2024.06—2025.06',
          tags: [],
          confirmed: true,
          delivery: 'unknown',
          numbers: [],
          sources: [{ file: '母稿.md', location: '第 1 行' }],
          entry: { org: '启航科技', title: '产品经理', start: '2024.06', end: '2025.06', current: false },
        },
        {
          id: 'p1-b1',
          section: '工作经历',
          group: '启航科技｜产品经理｜2024.06—2025.06',
          block: '启航科技｜产品经理｜2024.06—2025.06',
          kind: 'bullet',
          text: '熟练使用 SQL 完成运营报表核对与异常定位。',
          tags: ['SQL'],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: '母稿.md', location: '第 2 行' }],
        },
      ],
      conflicts: [],
      note: '初始测试母稿',
    });

    const job = await createJob(P1_USER, {
      company: '真实投递测试公司',
      title: '运营产品经理',
      jd: '岗位职责\n1. 负责日常报表核对。',
    });
    const draftRes = await generateDraft(P1_USER, job.id, { pages: 1, allowModel: false });
    const finalRes = await finalizeDraft(P1_USER, draftRes.draft.id, { confirmProvisional: true });

    // 1. pending -> closed must NOT fill appliedAt
    const appPending = await createApplication(P1_USER, {
      jobId: job.id,
      finalId: finalRes.id, // without confirmAttachmentSent -> must be ignored!
      status: 'pending',
    });
    expect(appPending.appliedAt).toBeNull();
    expect(appPending.finalId).toBeNull();

    const closedWithoutSending = await updateApplication(P1_USER, appPending.id, { status: 'closed' });
    expect(closedWithoutSending.status).toBe('closed');
    expect(closedWithoutSending.appliedAt).toBeNull();

    // 2. greeted also has appliedAt === null and no finalId
    const greetedApp = await updateApplication(P1_USER, appPending.id, { status: 'greeted' });
    expect(greetedApp.appliedAt).toBeNull();
    expect(greetedApp.finalId).toBeNull();

    // 3. markDiscoveredJobApplied in greeted / platform_resume never auto-attaches latestFinal
    const imp = await importDiscoveredJobs(P1_USER, {
      format: 'json',
      platform: 'liepin',
      json: [
        {
          company: '真实投递测试公司',
          title: '运营产品经理',
          url: 'https://www.liepin.com/job/lp-real-01.shtml',
          jd: '岗位职责\n1. 负责报表。',
        },
      ],
    });
    const dj = imp.items[0]!;
    // link dj to job so latestFinal exists on job!
    await db.update(careerDiscoveredJobs).set({ linkedJobId: job.id }).where(eq(careerDiscoveredJobs.id, dj.id));

    const afterGreet = await markDiscoveredJobApplied(P1_USER, dj.id, { stage: 'greeted' });
    expect(afterGreet.item.status).toBe('greeted');

    const afterPlatform = await markDiscoveredJobApplied(P1_USER, dj.id, { stage: 'platform_resume' });
    expect(afterPlatform.item.status).toBe('applied');
    let listedApps = await listApplications(P1_USER);
    let currentApp = listedApps.items.find((a) => a.id === afterPlatform.applicationId)!;
    expect(currentApp.status).toBe('platform_resume');
    expect(currentApp.appliedAt).not.toBeNull();
    expect(currentApp.finalId).toBeNull();

    // 4. Only user-confirmed attachment binds finalId
    const afterAttachment = await markDiscoveredJobApplied(P1_USER, dj.id, {
      stage: 'attachment_sent',
      finalId: finalRes.id,
      confirmAttachmentSent: true,
    });
    listedApps = await listApplications(P1_USER);
    currentApp = listedApps.items.find((a) => a.id === afterAttachment.applicationId)!;
    expect(currentApp.status).toBe('attachment_sent');
    expect(currentApp.finalId).toBe(finalRes.id);

    // 5. Liepin script distinguishes chat ('继续聊'/imOpen -> greeted) vs submit ('已投递' -> platform_resume)
    const liepinScript = buildDeliveryScript({ platform: 'liepin', url: 'https://www.liepin.com/job/1.shtml', mode: 'auto' });
    expect(liepinScript).toContain("updatedText === '已投递'");
    expect(liepinScript).toContain("deliveryAction: 'platform_resume'");
    expect(liepinScript).toContain("deliveryAction: 'greeted'");
  });

  it('[P1-3] updating an edited JD updates the job in place, keeps JD revisions, prevents duplicate jobs, and keeps finalized JD frozen', async () => {
    const initialJd = '岗位职责\n1. 负责订单结算流程。';
    const job = await createJob(P1_USER, {
      company: '同岗不重公司',
      title: '结算产品经理',
      jd: initialJd,
    });
    const jobsBefore = (await listJobs(P1_USER)) as Array<{ company: string }>;
    const sameNameCountBefore = jobsBefore.filter((j) => j.company === '同岗不重公司').length;
    expect(sameNameCountBefore).toBe(1);

    const draftRes = await generateDraft(P1_USER, job.id, { pages: 1, allowModel: false });
    const finalRes = await finalizeDraft(P1_USER, draftRes.draft.id, { confirmProvisional: true });
    expect(finalRes.jd).toBe(initialJd);

    const updatedJd = '岗位职责\n1. 负责订单结算与异常对账。\n任职要求\n1. 熟练使用 SQL。';
    const updatedJob = await updateJob(P1_USER, job.id, { jd: updatedJd });
    expect(updatedJob?.id).toBe(job.id);
    expect(updatedJob?.jdRevisions).toHaveLength(2);
    expect(updatedJob?.jdRevisions?.[0]?.jd).toBe(initialJd);
    expect(updatedJob?.jdRevisions?.[1]?.jd).toBe(updatedJd);

    const jobsAfter = (await listJobs(P1_USER)) as Array<{ company: string }>;
    expect(jobsAfter.filter((j) => j.company === '同岗不重公司')).toHaveLength(1);

    const [finalRow] = await db.select().from(careerFinals).where(eq(careerFinals.id, finalRes.id)).limit(1);
    expect(finalRow?.jd).toBe(initialJd);
  });

  it('[P1-4] splits mixed mandatory and bonus clauses per sentence and persists manual classification', async () => {
    const reqs = splitRequirements('必须有三年仓储实施经验；有 WMS 经验优先');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]?.text).toContain('三年仓储实施经验');
    expect(reqs[0]?.kind).toBe('硬性要求');
    expect(reqs[1]?.text).toContain('WMS 经验优先');
    expect(reqs[1]?.kind).toBe('加分项');

    const job = await createJob(P1_USER, {
      company: '子句修正公司',
      title: 'WMS 产品经理',
      jd: '必须有三年仓储实施经验；有 WMS 经验优先',
    });
    const flipped = job.requirements.map((r, idx) =>
      idx === 1 ? { ...r, kind: '硬性要求' as const, manualKind: true } : r,
    );
    await updateJob(P1_USER, job.id, { requirements: flipped });
    const reloaded = await getJob(P1_USER, job.id);
    expect(reloaded?.requirements[1]?.kind).toBe('硬性要求');
    expect(reloaded?.requirements[1]?.manualKind).toBe(true);
  });

  it('[P1-5] separates evidenced tools from unverified experience thresholds and caps score below 100 / strong', () => {
    const masterFacts: Fact[] = [
      {
        id: 'sql-only',
        section: '专业技能',
        group: '专业技能',
        block: '专业技能',
        kind: 'bullet',
        text: '熟练使用 SQL。',
        tags: ['SQL'],
        confirmed: true,
        delivery: 'live',
        numbers: [],
        sources: [{ file: '母稿.md', location: '第 1 行' }],
      },
    ];
    const reqs = splitRequirements('任职要求\n1. 五年以上 SQL 经验');
    const score = scoreDiscoveredJob('任职要求\n1. 五年以上 SQL 经验', reqs, masterFacts);

    expect(score.matchScore).toBeLessThan(100);
    expect(score.fitLevel).not.toBe('strong');
    expect(score.highlights).toHaveLength(0);

    const breakdown = score.matchBreakdown[0]!;
    expect(breakdown.status).toBe('partial_unverified');
    expect(breakdown.signals.some((s) => s.label === 'SQL 有证据' && s.status === 'evidenced' && s.evidenceFacts[0]?.factId === 'sql-only')).toBe(true);
    expect(breakdown.signals.some((s) => s.label === '五年经验待核实' && s.status === 'unverified')).toBe(true);
  });

  it('[P1-6] updating master resume refreshes discovered job scores while preserving bookmarks and application records', async () => {
    const imp = await importDiscoveredJobs(P1_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          company: '刷新联动科技',
          title: '高级数据产品经理',
          url: 'https://www.zhipin.com/job_detail/qa-p16.html',
          jd: '任职要求\n1. 精通 ClickHouse 列式数据库与实时指标监控。',
        },
      ],
    });
    const target = imp.items[0]!;
    expect(target.missingSkills).toContain('ClickHouse');
    const scoreBefore = target.matchScore;

    // Bookmark + record application before updating master
    await updateDiscoveredJob(P1_USER, target.id, { status: 'shortlisted' });
    await markDiscoveredJobApplied(P1_USER, target.id, { stage: 'greeted' });

    const beforeApps = await listApplications(P1_USER);
    const appForTarget = beforeApps.items.find((a) => a.company === '刷新联动科技');
    expect(appForTarget?.status).toBe('greeted');

    // Add confirmed ClickHouse bullet via appendParagraph -> triggers auto rescore
    const latestRevs = await db
      .select({ revision: careerMasterRevisions.revision })
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, P1_USER));
    const currentRev = Math.max(...(latestRevs as Array<{ revision: number }>).map((r) => r.revision));

    await appendParagraph(P1_USER, {
      baseRevision: currentRev,
      section: '工作经历',
      group: '启航科技｜产品经理｜2024.06—2025.06',
      text: '主导基于 ClickHouse 的实时指标监控看板建设，完成上线验收。',
    });

    const afterList = await listDiscoveredJobs(P1_USER);
    const refreshed = afterList.items.find((i) => i.id === target.id)!;
    expect(refreshed.matchScore).toBeGreaterThan(scoreBefore);
    expect(refreshed.missingSkills).not.toContain('ClickHouse');
    // Still preserves greeted status & application row
    expect(refreshed.status).toBe('greeted');
    const afterApps = await listApplications(P1_USER);
    expect(afterApps.items.some((a) => a.id === appForTarget?.id && a.status === 'greeted')).toBe(true);

    // Explicit rescore is also idempotent and preserves shortlisted status on another job
    await updateDiscoveredJob(P1_USER, target.id, { status: 'shortlisted' });
    await rescoreDiscoveredJobs(P1_USER);
    const afterManualRescore = await listDiscoveredJobs(P1_USER);
    expect(afterManualRescore.items.find((i) => i.id === target.id)?.status).toBe('shortlisted');
  });

  it('[P1-7] all three workbench links (jobs, applications, growth) point to /career/jobs/[draftId] instead of 404 /career/drafts/', () => {
    const root = join(process.cwd(), 'src', 'components', 'career');
    const jobsSrc = readFileSync(join(root, 'jobs-page.tsx'), 'utf8');
    const appsSrc = readFileSync(join(root, 'applications-page.tsx'), 'utf8');
    const growthSrc = readFileSync(join(root, 'growth-page.tsx'), 'utf8');

    expect(jobsSrc).toContain('/career/jobs/${draft.id}');
    expect(appsSrc).toContain('/career/jobs/${item.latestDraftId}');
    expect(growthSrc).toContain('/career/jobs/${draft.id}');
    expect(growthSrc).toContain('/career/jobs/${r.draftId}');

    expect(appsSrc).not.toContain('/career/drafts/');
    expect(growthSrc).not.toContain('/career/drafts/');
    expect(jobsSrc).not.toContain('/career/drafts/');
  });
});
