import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
  const dir = path.join(os.tmpdir(), `career-v0130-test-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { createApplication, listApplications, updateApplication } from './applications';
import {
  importDiscoveredJobs,
  listDiscoveredJobs,
  promoteDiscoveredJobToJob,
  updateDiscoveredJob,
} from './discovery';
import { importLearnedSkill, listSkillGrowth } from './growth';
import { resolveInterviewJobContext, syncInterviewDebriefToWorkbench } from './interview-sync';
import {
  finalizeDraft,
  generateDraft,
  getDraft,
  getFinal,
  getJob,
  getMaster,
  reviseDraft,
  saveMaster,
  startDraftInterview,
  syncDraftWithLatestMaster,
  updateJob,
} from './service';
import { exportBundle, restoreBundle } from './transfer';
import type { Fact } from './types';

const TEST_USER = 'test-user-workbench-v0130';

function makeFact(id: string, text: string, section = '工作经历', group = '智服科技｜AI产品经理'): Fact {
  return {
    id,
    section,
    group,
    block: group,
    kind: 'bullet',
    text,
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: '母稿.md', location: '第 1 段' }],
  };
}

describe('CareerWorkbench v0.13.0 cross-module cascades & capabilities', () => {
  beforeAll(async () => {
    await dbReady;
    const now = new Date();
    await db
      .insert(users)
      .values({
        id: TEST_USER,
        email: 'v0130-test@example.com',
        name: '测试候选人',
        authType: 'local',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    await saveMaster(TEST_USER, {
      baseRevision: 0,
      note: '初始化测试母简历',
      facts: [
        {
          id: 'fact-basic-name',
          section: '基本信息',
          group: '个人信息',
          block: '个人信息',
          kind: 'field',
          text: '姓名：测试候选人',
          tags: [],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: '母稿.md', location: '基本信息' }],
        },
        {
          id: 'fact-work-header',
          section: '工作经历',
          group: '智服科技｜AI产品经理',
          block: '智服科技｜AI产品经理',
          kind: 'header',
          text: '智服科技｜AI产品经理｜2023.01—至今',
          tags: [],
          confirmed: true,
          delivery: 'live',
          numbers: [],
          sources: [{ file: '母稿.md', location: '第 1 行' }],
        },
        makeFact('fact-work-1', '负责企业级智能客服对话机器人规划，上线 3 个核心行业知识库场景。'),
        makeFact('fact-work-2', '主导需求评审与指标归因，推动客服自动解决率提升 18%。'),
      ],
    });
  });

  afterAll(() => {
    adapter.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('C1: importLearnedSkill writes to master and triggers discovery pool rescore', async () => {
    await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          company: '云智Agent科技',
          title: 'AI Agent 产品经理',
          city: '深圳',
          salary: '30-45K',
          jd: '岗位职责：\n1. 负责 LangGraph 多智能体编排与工具调用规划。\n任职要求：\n1. 熟悉 LangGraph 框架并具备实际项目经验。',
        },
      ],
    });

    const beforeMaster = await getMaster(TEST_USER);
    const revBefore = beforeMaster!.revision;

    await importLearnedSkill(TEST_USER, 'LangGraph', {
      skillName: 'LangGraph',
      text: '独立完成 LangGraph 多智能体编排原型设计，打通 4 个业务工具节点调用并完成内部评测。',
      section: '项目经历',
      delivery: 'prototype',
    });

    const afterMaster = await getMaster(TEST_USER);
    expect(afterMaster!.revision).toBeGreaterThan(revBefore);

    const listAfter = await listDiscoveredJobs(TEST_USER, {});
    const target = listAfter.items.find((i) => i.company === '云智Agent科技');
    expect(target).toBeDefined();
    expect(target!.scoredMasterRevision).toBe(afterMaster!.revision);
  });

  it('C2: syncDraftWithLatestMaster pulls newly confirmed facts while keeping customized picks', async () => {
    const list = await listDiscoveredJobs(TEST_USER, {});
    const target = list.items.find((i) => i.company === '云智Agent科技')!;
    const promoted = await promoteDiscoveredJobToJob(TEST_USER, target.id, { createDraft: true });
    expect(promoted.draftId).toBeTruthy();

    const customText = '手动精修：负责企业智能客服对话机器人产品设计，覆盖 3 大核心知识库场景。';
    const revised = await reviseDraft(TEST_USER, promoted.draftId!, {
      edits: { 'fact-work-1': customText },
    });

    const latestMaster = await getMaster(TEST_USER);
    const nextFacts: Fact[] = [
      ...(latestMaster!.facts as Fact[]),
      makeFact('fact-work-new-v130', '搭建 RAG 评测基准集并完成多轮召回优化实验。', '项目经历', 'AI 知识库评测'),
    ];
    const savedMaster = await saveMaster(TEST_USER, {
      baseRevision: latestMaster!.revision,
      facts: nextFacts,
      note: '新增 RAG 评测经历',
    });

    const staleView = await getDraft(TEST_USER, promoted.draftId!);
    expect(staleView!.latestMasterRevision).toBe(savedMaster.revision);
    expect(staleView!.latestMasterRevision).toBeGreaterThan(staleView!.masterRevision);

    const synced = await syncDraftWithLatestMaster(TEST_USER, promoted.draftId!, revised!.revision);
    expect(synced).toBeTruthy();
    expect(synced!.masterRevision).toBe(savedMaster.revision);
    expect(synced!.facts.some((f) => f.id === 'fact-work-new-v130')).toBe(true);
    const preservedPick = synced!.picks.find((p) => p.factId === 'fact-work-1');
    expect(preservedPick?.text).toBe(customText);
  });

  it('C3 + G3: application changes sync discovery status and persist nextActionAt across bundle round-trip', async () => {
    const list = await listDiscoveredJobs(TEST_USER, {});
    const target = list.items.find((i) => i.company === '云智Agent科技')!;
    expect(target.linkedJobId).toBeTruthy();

    const created = await createApplication(TEST_USER, {
      jobId: target.linkedJobId!,
      status: 'greeted',
      notes: 'BOSS 初步沟通',
      debrief: {
        nextActionAt: '2026-12-20',
        nextActionNote: '跟进 HR 是否安排一面',
      },
    });
    expect(created.debrief.nextActionAt).toBe('2026-12-20');
    expect(created.debrief.nextActionNote).toBe('跟进 HR 是否安排一面');

    let discList = await listDiscoveredJobs(TEST_USER, {});
    let syncedDisc = discList.items.find((i) => i.id === target.id)!;
    expect(syncedDisc.applicationId).toBe(created.id);
    expect(syncedDisc.applicationStatus).toBe('greeted');

    await updateApplication(TEST_USER, created.id, {
      status: 'interview_1',
      debrief: {
        weakPoints: ['指标归因'],
        missingSkills: ['SQL'],
        reflections: '加强实验复盘',
        nextActionAt: '2026-12-22',
        nextActionNote: '准备一面项目深挖',
      },
    });

    discList = await listDiscoveredJobs(TEST_USER, {});
    syncedDisc = discList.items.find((i) => i.id === target.id)!;
    expect(syncedDisc.applicationStatus).toBe('interview_1');
    expect(syncedDisc.status).toBe('applied');

    const bundle = await exportBundle(TEST_USER);
    await restoreBundle(TEST_USER, bundle, { scope: 'all', replace: true });
    const appsAfterRestore = await listApplications(TEST_USER);
    const restoredApp = appsAfterRestore.items.find((a) => a.company === '云智Agent科技');
    expect(restoredApp).toBeDefined();
    expect(restoredApp?.debrief.nextActionAt).toBe('2026-12-22');
    expect(restoredApp?.debrief.nextActionNote).toBe('准备一面项目深挖');
  });

  it('C4 + G2: bidirectional JD sync keeps finalized snapshots immutable and batch promote works', async () => {
    await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'liepin',
      json: [
        {
          company: '星河机器人',
          title: '具身智能产品经理',
          city: '上海',
          salary: '35-50K',
          jd: '岗位职责：\n1. 负责机器人调度平台产品设计。\n任职要求：\n1. 有 B 端工作流经验。',
        },
        {
          company: '未来智能体',
          title: '大模型平台 PM',
          city: '杭州',
          salary: '28-40K',
          jd: '岗位职责：\n1. 负责企业知识库与对话流搭建。\n任职要求：\n1. 熟悉 RAG 与 Agent。',
        },
      ],
    });

    const pool = await listDiscoveredJobs(TEST_USER, {});
    const batchTargets = pool.items.filter((i) => i.company === '星河机器人' || i.company === '未来智能体');
    expect(batchTargets).toHaveLength(2);

    const promotedBatch = await Promise.all(
      batchTargets.map((item) => promoteDiscoveredJobToJob(TEST_USER, item.id, { createDraft: true })),
    );
    expect(promotedBatch.every((r) => Boolean(r.jobId && r.draftId))).toBe(true);

    const firstDisc = batchTargets[0];
    const firstPromoted = promotedBatch[0];
    const finalized = await finalizeDraft(TEST_USER, firstPromoted.draftId!, { confirmProvisional: true });
    const finalBefore = await getFinal(TEST_USER, finalized.id);
    const snapshotJdBefore = finalBefore!.jd;

    await updateJob(TEST_USER, firstPromoted.jobId, {
      jd: '岗位职责：\n1. 更新后 JD：负责多机器人协同与仿真评测闭环。\n任职要求：\n1. 精通调度系统设计。',
    });

    const poolAfterJobEdit = await listDiscoveredJobs(TEST_USER, {});
    const syncedDisc = poolAfterJobEdit.items.find((i) => i.id === firstDisc.id)!;
    expect(syncedDisc.jd).toContain('多机器人协同与仿真评测闭环');

    await updateDiscoveredJob(TEST_USER, firstDisc.id, {
      jd: '岗位职责：\n1. 发现侧修改 JD：补充 ROS2 场景对接需求。\n任职要求：\n1. 熟悉软硬件协同。',
    });

    const jobAfterDiscEdit = await getJob(TEST_USER, firstPromoted.jobId);
    expect(jobAfterDiscEdit!.jd).toContain('ROS2 场景对接需求');
    expect((jobAfterDiscEdit!.jdRevisions?.length ?? 0)).toBeGreaterThanOrEqual(2);

    const finalAfter = await getFinal(TEST_USER, finalized.id);
    expect(finalAfter!.jd).toBe(snapshotJdBefore);
  });

  it('C6 + G5: interview session resolves career job context and syncs debrief + gap skills', async () => {
    const pool = await listDiscoveredJobs(TEST_USER, {});
    const target = pool.items.find((i) => i.company === '未来智能体')!;
    const draftId = target.latestDraftId!;
    const { sessionId } = await startDraftInterview(TEST_USER, draftId, [
      {
        type: 'hr',
        name: '林面试官',
        title: '资深招聘专家',
        avatar: 'hr',
        bio: '测试面试官',
        style: '严谨',
        focusAreas: ['项目复盘'],
        systemPrompt: '测试用系统提示词',
        personality: '专业',
      },
    ]);

    const ctx = await resolveInterviewJobContext(TEST_USER, sessionId);
    expect(ctx.linked).toBe(true);
    expect(ctx.jobId).toBe(target.linkedJobId);
    expect(ctx.draftId).toBe(draftId);

    const synced = await syncInterviewDebriefToWorkbench(TEST_USER, {
      sessionId,
      weakPoints: ['RAG 召回率评估边界'],
      missingSkills: ['RAGAS'],
      reflections: '需要补充离线评测指标设计案例。',
    });
    expect(synced.skillsAdded).toBe(1);

    const apps = await listApplications(TEST_USER);
    const jobApp = apps.items.find((a) => a.jobId === target.linkedJobId);
    expect(jobApp).toBeDefined();
    expect(jobApp!.debrief.weakPoints).toContain('RAG 召回率评估边界');
    expect(jobApp!.debrief.missingSkills).toContain('RAGAS');

    const growth = await listSkillGrowth(TEST_USER, []);
    expect(growth.skills.some((s) => s.skillName === 'RAGAS')).toBe(true);
  });

  it('hook-order guard: no career component calls React hooks after a skeleton early return', () => {
    const careerDir = join(process.cwd(), 'src', 'components', 'career');
    const files = readdirSync(careerDir).filter((f) => f.endsWith('.tsx'));
    const skeletonReturnRe = /return\s+<(?:MasterSkeleton|DiscoverySplitSkeleton|CardListSkeleton)\b/;
    const hookCallRe = /\b(?:useState|useEffect|useMemo|useCallback|useRef|useDirtyForm)\s*\(/;

    for (const file of files) {
      const lines = readFileSync(join(careerDir, file), 'utf8').split(/\r?\n/);
      let sawSkeletonReturn = false;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        // Reset when entering a subsequent top-level component/helper declaration
        if (/^(?:export\s+)?function\s+[A-Z]/.test(line)) {
          sawSkeletonReturn = false;
        }
        if (skeletonReturnRe.test(line)) {
          sawSkeletonReturn = true;
          continue;
        }
        if (sawSkeletonReturn && hookCallRe.test(line)) {
          throw new Error(`${file}:${i + 1} calls hook after skeleton early return: ${line.trim()}`);
        }
      }
    }
  });
});
