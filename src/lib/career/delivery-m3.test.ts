import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-m3-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerApplications, careerDeliveryQueue, careerMasterRevisions } from '@/lib/db/schema-career';
import { eq } from 'drizzle-orm';
import {
  buildDeliveryScript,
  classifyDeliveryFault,
} from '../../../electron/main/discovery/delivery-scripts';
import { listApplications } from './applications';
import {
  MAX_SAFE_DAILY,
  clearFinishedDeliveryTasks,
  effectivePlatformDailyLimit,
  enqueueDeliveryTasks,
  listDeliveryQueue,
  preflightDeliveryTask,
  recordDeliveryOutcome,
  updateDeliveryTask,
} from './delivery';
import { importDiscoveredJobs, listDiscoveredJobs, saveDiscoverySettings } from './discovery';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-delivery-m3';

const MASTER_FACTS: Fact[] = [
  {
    id: 'f-m3-bullet',
    section: '工作经历',
    group: '示例科技｜产品经理',
    block: '示例科技｜产品经理',
    kind: 'bullet',
    text: '负责智能客服与工单系统规划，上线后日均处理 320 个会话。',
    tags: ['智能客服'],
    confirmed: true,
    delivery: 'live',
    numbers: ['320 个'],
    sources: [{ file: '合成母稿.md', location: '第 1 行' }],
  },
];

beforeAll(async () => {
  await dbReady;
  await db
    .insert(users)
    .values({
      id: TEST_USER_ID,
      name: '队列测试用户',
      email: 'test-m3@example.invalid',
      authType: 'local',
    })
    .onConflictDoNothing();
  await db.insert(careerMasterRevisions).values({
    id: 'm3-master-rev-1',
    userId: TEST_USER_ID,
    revision: 1,
    facts: MASTER_FACTS,
    conflicts: [],
    note: '合成测试母简历',
  });
});

afterAll(async () => {
  await adapter.close();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error on Windows
  }
});

describe('M3 Controlled Delivery Queue & Safety Guards', () => {
  it('bounds platform daily limits by MAX_SAFE_DAILY', () => {
    expect(effectivePlatformDailyLimit(undefined)).toBe(MAX_SAFE_DAILY);
    expect(effectivePlatformDailyLimit(0)).toBe(MAX_SAFE_DAILY);
    expect(effectivePlatformDailyLimit(300)).toBe(MAX_SAFE_DAILY);
    expect(effectivePlatformDailyLimit(80)).toBe(80);
  });

  it('enqueues valid jobs in dry_run mode, skips filtered jobs, generates BOSS greeting, enforces preflight & syncs sent to applications', async () => {
    await saveDiscoverySettings(TEST_USER_ID, {
      companyBlacklist: ['拦截公司'],
    });

    const imp = await importDiscoveredJobs(TEST_USER_ID, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          company: '正常企业甲',
          title: 'AI 产品经理',
          salary: '25-35K',
          url: 'https://www.zhipin.com/job_detail/m3boss1.html',
          jd: '负责智能客服产品规划',
        },
        {
          company: '猎聘正常企业乙',
          title: '大模型产品经理',
          salary: '30-40K',
          url: 'https://www.liepin.com/job/12345678.shtml',
          jd: '负责大模型工作流设计',
        },
        {
          company: '拦截公司',
          title: '过滤岗位',
          url: 'https://www.zhipin.com/job_detail/m3blocked.html',
          jd: '将被黑名单拦截',
        },
      ],
    });

    const bossJob = imp.items.find((i) => i.company === '正常企业甲')!;
    const liepinJob = imp.items.find((i) => i.company === '猎聘正常企业乙')!;
    const blockedJob = imp.items.find((i) => i.company === '拦截公司')!;

    const enq = await enqueueDeliveryTasks(TEST_USER_ID, {
      discoveredJobIds: [bossJob.id, liepinJob.id, blockedJob.id],
    });
    expect(enq.enqueued).toBe(2);
    expect(enq.skippedFiltered).toBe(1);

    const bossTask = enq.items.find((t) => t.discoveredJobId === bossJob.id)!;
    const liepinTask = enq.items.find((t) => t.discoveredJobId === liepinJob.id)!;
    expect(bossTask.mode).toBe('dry_run');
    expect(bossTask.status).toBe('queued');
    expect(bossTask.greeting.length).toBeGreaterThan(10); // Auto-generated safe local greeting
    expect(liepinTask.greetingPolicy).toBe('app_preset');

    // Re-enqueuing same active jobs updates mode instead of creating duplicate rows
    const reEnq = await enqueueDeliveryTasks(TEST_USER_ID, {
      discoveredJobIds: [bossJob.id],
      mode: 'semi_auto',
    });
    expect(reEnq.enqueued).toBe(0);
    expect(reEnq.updated).toBe(1);

    // Clear BOSS greeting -> auto preflight should block with greeting_missing
    await updateDeliveryTask(TEST_USER_ID, bossTask.id, { greeting: '' });
    const blockedPreflight = await preflightDeliveryTask(TEST_USER_ID, bossTask.id, {
      modeOverride: 'auto',
    });
    expect(blockedPreflight.allowed).toBe(false);
    expect(blockedPreflight.faultCode).toBe('greeting_missing');

    // Restore greeting -> auto preflight succeeds
    await updateDeliveryTask(TEST_USER_ID, bossTask.id, { greeting: '您好，有相关智能客服经验，期待交流。' });
    const okPreflight = await preflightDeliveryTask(TEST_USER_ID, bossTask.id, {
      modeOverride: 'auto',
    });
    expect(okPreflight.allowed).toBe(true);
    expect(okPreflight.task.status).toBe('running');

    // Record BOSS greeting -> updates queue, sets discovered job to greeted, and creates greeted application WITHOUT false appliedAt or auto-bound finalId
    const outcome = await recordDeliveryOutcome(TEST_USER_ID, bossTask.id, {
      status: 'sent',
      mode: 'auto',
      deliveryAction: 'greeted',
      resultMessage: '已确认消息气泡发出',
    });
    expect(outcome.task.status).toBe('sent');
    expect(outcome.task.sentAt).not.toBeNull();
    expect(outcome.applicationId).toBeTruthy();

    const apps = await listApplications(TEST_USER_ID);
    const syncedApp = apps.items.find((a) => a.id === outcome.applicationId);
    expect(syncedApp?.status).toBe('greeted');
    expect(syncedApp?.appliedAt).toBeNull();
    expect(syncedApp?.finalId).toBeNull();
    expect(syncedApp?.company).toBe('正常企业甲');
    expect(syncedApp?.jobLink).toBe('https://www.zhipin.com/job_detail/m3boss1.html');

    const discoveredAfter = await listDiscoveredJobs(TEST_USER_ID);
    expect(discoveredAfter.items.find((i) => i.id === bossJob.id)?.status).toBe('greeted');

    // Confirming platform_resume updates application to platform_resume with appliedAt but still no finalId
    const resumeOutcome = await recordDeliveryOutcome(TEST_USER_ID, bossTask.id, {
      status: 'sent',
      mode: 'semi_auto',
      deliveryAction: 'platform_resume',
      resultMessage: '确认已发平台简历',
    });
    const appsAfterResume = await listApplications(TEST_USER_ID);
    const updatedApp = appsAfterResume.items.find((a) => a.id === resumeOutcome.applicationId);
    expect(updatedApp?.status).toBe('platform_resume');
    expect(updatedApp?.appliedAt).not.toBeNull();
    expect(updatedApp?.finalId).toBeNull();
    const discoveredAfterResume = await listDiscoveredJobs(TEST_USER_ID);
    expect(discoveredAfterResume.items.find((i) => i.id === bossJob.id)?.status).toBe('applied');

    // 30-day dedup prevents re-queuing the sent job without forceRequeue
    const dedupRes = await enqueueDeliveryTasks(TEST_USER_ID, {
      discoveredJobIds: [bossJob.id],
    });
    expect(dedupRes.skippedDuplicates).toBe(1);

    // Daily quota enforcement when sentToday >= dailyLimit
    const settings = await saveDiscoverySettings(TEST_USER_ID, {
      platforms: [
        {
          id: 'liepin',
          name: '猎聘',
          builtin: true,
          enabled: true,
          priority: 1,
          dailyLimit: 1,
          greetingPolicy: 'app_preset',
          repeatChat: false,
          baseUrl: 'https://www.liepin.com',
        },
      ],
    });
    void settings;
    await db
      .update(careerDeliveryQueue)
      .set({ platform: 'liepin', status: 'sent', sentAt: new Date() })
      .where(eq(careerDeliveryQueue.id, bossTask.id));
    const quotaBlocked = await preflightDeliveryTask(TEST_USER_ID, liepinTask.id, {
      modeOverride: 'auto',
    });
    expect(quotaBlocked.allowed).toBe(false);
    expect(quotaBlocked.faultCode).toBe('daily_limit');

    // Clear finished tasks removes sent rows only
    const cleared = await clearFinishedDeliveryTasks(TEST_USER_ID);
    expect(cleared).toBe(1);
    const remainingQueue = await listDeliveryQueue(TEST_USER_ID);
    expect(remainingQueue.items.some((t) => t.id === liepinTask.id)).toBe(true);
    expect(remainingQueue.items.some((t) => t.id === bossTask.id)).toBe(false);
    void careerApplications;
  });

  it('builds valid Electron delivery scripts and classifies fault scopes accurately', () => {
    const bossDry = buildDeliveryScript({
      platform: 'boss',
      url: 'https://www.zhipin.com/job_detail/1.html',
      mode: 'dry_run',
      repeatChat: false,
    });
    expect(bossDry).toContain('立即沟通');
    expect(bossDry).toContain('继续沟通');

    const liepinAuto = buildDeliveryScript({
      platform: 'liepin',
      url: 'https://www.liepin.com/job/1.shtml',
      mode: 'auto',
      greetingPolicy: 'app_preset',
    });
    expect(liepinAuto).toContain('聊一聊');
    expect(liepinAuto).toContain("deliveryAction: 'greeted'");
    expect(liepinAuto).toContain("deliveryAction: 'platform_resume'");

    const genericSemi = buildDeliveryScript({
      platform: 'yupao',
      url: 'https://www.yupao.com/1',
      mode: 'semi_auto',
    });
    expect(genericSemi).toContain('awaiting_confirm');

    expect(classifyDeliveryFault('paused_challenge', 'challenge')).toBe('queue');
    expect(classifyDeliveryFault('failed', 'login_required')).toBe('platform');
    expect(classifyDeliveryFault('failed', 'daily_limit')).toBe('platform');
    expect(classifyDeliveryFault('failed', 'button_missing')).toBe('task');
  });
});
