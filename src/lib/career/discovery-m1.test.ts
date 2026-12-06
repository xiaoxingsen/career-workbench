import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-m1-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { db, dbReady, adapter } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerMasterRevisions } from '@/lib/db/schema-career';
import {
  addCompanyToBlacklist,
  evaluateDiscoveryFilters,
  getDiscoverySettings,
  importDiscoveredJobs,
  listDiscoveredJobs,
  markDiscoveredJobApplied,
  parseCsvJobs,
  parseGetJobsSqlite,
  parsePastedJobsText,
  parseStructuredJobsJson,
  promoteDiscoveredJobToJob,
  saveDiscoverySettings,
  updateDiscoveredJob,
} from './discovery';
import { generateJobGreeting } from './greeting';
import { listSkillGrowth } from './growth';
import { renderPdfToImage } from './image-resume';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-discovery-m1';

const MASTER_FACTS: Fact[] = [
  {
    id: 'f-name',
    section: '基本信息',
    group: '姓名',
    block: '姓名',
    kind: 'field',
    text: '姓名：测试甲',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 1 行' }],
  },
  {
    id: 'f-header',
    section: '工作经历',
    group: '智服科技｜产品经理｜2023.01—2025.06',
    block: '智服科技｜产品经理｜2023.01—2025.06',
    kind: 'header',
    text: '智服科技｜产品经理｜2023.01—2025.06',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 3 行' }],
    entry: { org: '智服科技', title: '产品经理', start: '2023.01', end: '2025.06', current: false },
  },
  {
    id: 'f-bullet-1',
    section: '工作经历',
    group: '智服科技｜产品经理｜2023.01—2025.06',
    block: '智服科技｜产品经理｜2023.01—2025.06',
    kind: 'bullet',
    text: '负责智能客服坐席工作台与工单路由设计，推动上线后日均处理 320 个会话。',
    tags: ['智能客服', '工单系统'],
    confirmed: true,
    delivery: 'live',
    numbers: ['320 个'],
    sources: [{ file: '合成母稿.md', location: '第 4 行' }],
  },
];

beforeAll(async () => {
  await dbReady;
  await db
    .insert(users)
    .values({
      id: TEST_USER_ID,
      name: '测试用户',
      email: 'test-m1@example.invalid',
      authType: 'local',
    })
    .onConflictDoNothing();
  await db.insert(careerMasterRevisions).values({
    id: 'master-rev-1',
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

describe('M1 Pluggable Discovery Importers & Filters', () => {
  it('enables boss and liepin by default and supports adding custom platforms', async () => {
    const initial = await getDiscoverySettings(TEST_USER_ID);
    const boss = initial.platforms.find((p) => p.id === 'boss');
    const liepin = initial.platforms.find((p) => p.id === 'liepin');
    const zhilian = initial.platforms.find((p) => p.id === 'zhilian');
    expect(boss?.enabled).toBe(true);
    expect(liepin?.enabled).toBe(true);
    expect(zhilian?.enabled).toBe(false);

    const saved = await saveDiscoverySettings(TEST_USER_ID, {
      platforms: [
        ...initial.platforms,
        {
          id: 'nowcoder',
          name: '牛客网',
          builtin: false,
          enabled: true,
          priority: 8,
          dailyLimit: 50,
          greetingPolicy: 'manual_only',
          repeatChat: false,
          baseUrl: 'https://www.nowcoder.com',
        },
      ],
    });
    expect(saved.platforms.some((p) => p.id === 'nowcoder' && !p.builtin && p.enabled)).toBe(true);
  });

  it('parses pasted text, JSON, and CSV across platforms cleanly', () => {
    const pasted = parsePastedJobsText(
      [
        '公司：示例智能',
        '岗位：AI 产品经理',
        '薪资：25-35K',
        '城市：深圳',
        '链接：https://www.zhipin.com/job_detail/abc123.html?ka=search_1',
        '任职要求：',
        '1. 熟悉智能客服系统与 LangGraph 工作流编排。',
        '立即沟通',
        '---',
        '公司：猎聘示例公司',
        '岗位：高级产品经理',
        '链接：https://www.liepin.com/job/999.shtml',
        '职责描述：负责大模型产品设计。',
      ].join('\n'),
      'boss',
    );
    expect(pasted).toHaveLength(2);
    expect(pasted[0]?.platform).toBe('boss');
    expect(pasted[0]?.jd).not.toContain('立即沟通');
    expect(pasted[1]?.platform).toBe('liepin');

    const jsonJobs = parseStructuredJobsJson({
      jobs: [
        {
          companyName: '星辰科技',
          jobName: 'Agent PM',
          jobUrl: 'https://www.liepin.com/job/1.shtml',
          description: '熟悉 Dify',
          sourceMeta: { importedFrom: 'electron-live-vue', securityId: 'sec_123', lid: 'lid_456' },
        },
      ],
    });
    expect(jsonJobs).toHaveLength(1);
    expect(jsonJobs[0]?.platform).toBe('liepin');
    expect(jsonJobs[0]?.sourceMeta).toMatchObject({
      importedFrom: 'electron-live-vue',
      securityId: 'sec_123',
      lid: 'lid_456',
    });

    const csvJobs = parseCsvJobs('公司,岗位,薪资,链接,岗位描述\n云帆科技,产品经理,20-30K,https://www.zhipin.com/job_detail/2.html,熟悉客服与SQL');
    expect(csvJobs).toHaveLength(1);
    expect(csvJobs[0]?.company).toBe('云帆科技');
  });

  it('parses synthetic getjobs.db SQLite database safely and extracts blacklist', () => {
    const scratchDir = mkdtempSync(join(tmpdir(), 'getjobs-fixture-'));
    const dbPath = join(scratchDir, 'getjobs.db');
    const rawDb = new Database(dbPath);
    rawDb.exec(`
      CREATE TABLE boss_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_name TEXT,
        job_name TEXT,
        salary TEXT,
        city TEXT,
        href TEXT,
        job_info TEXT,
        hr_active TEXT,
        status TEXT
      );
      CREATE TABLE blacklist_company (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_name TEXT
      );
      INSERT INTO boss_jobs (company_name, job_name, salary, city, href, job_info, hr_active, status)
      VALUES ('外包示例公司', '测试产品经理', '12-18K', '深圳', 'https://www.zhipin.com/job_detail/gz1.html', '负责驻场项目交付。', '半年前活跃', '0');
      INSERT INTO boss_jobs (company_name, job_name, salary, city, href, job_info, hr_active, status)
      VALUES ('前沿智能', 'AI 客服产品经理', '25-35K', '深圳', 'https://www.zhipin.com/job_detail/gz2.html', '负责智能客服坐席工作台，精通 LangGraph。', '刚刚活跃', '0');
      INSERT INTO blacklist_company (company_name) VALUES ('黑名单企业甲');
    `);
    const buf = rawDb.serialize();
    rawDb.close();
    rmSync(scratchDir, { recursive: true, force: true });

    const parsed = parseGetJobsSqlite(buf);
    expect(parsed.jobs).toHaveLength(2);
    expect(parsed.blacklistedCompanies).toEqual(['黑名单企业甲']);
  });

  it('evaluates deterministic filters (blacklist, inactive HR, expiry, salary, interview mode)', async () => {
    const settings = await getDiscoverySettings(TEST_USER_ID);
    const reasons = evaluateDiscoveryFilters(
      {
        company: '黑名单企业甲有限公司',
        title: '驻场外包产品',
        salary: '10-15K',
        hrActive: '半年前活跃',
        headhunter: true,
        jd: '线下面试，截止日期：2024年01月01日',
      },
      {
        ...settings,
        companyBlacklist: ['黑名单企业甲'],
        keywordBlacklist: ['外包'],
        excludeHeadhunter: true,
        excludeInactiveHr: true,
        interviewMode: 'online',
        minSalaryK: 20,
      },
      new Date('2026-11-30T12:00:00Z'),
    );
    expect(reasons.some((r) => r.includes('公司黑名单'))).toBe(true);
    expect(reasons.some((r) => r.includes('关键词黑名单'))).toBe(true);
    expect(reasons.some((r) => r.includes('猎头'))).toBe(true);
    expect(reasons.some((r) => r.includes('活跃度'))).toBe(true);
    expect(reasons.some((r) => r.includes('截止日期'))).toBe(true);
    expect(reasons.some((r) => r.includes('线下面试'))).toBe(true);
    expect(reasons.some((r) => r.includes('薪资上限'))).toBe(true);
  });
});

describe('M1 End-to-End Discovery -> Skill Growth -> Greeting -> Promote -> Apply -> Image Resume', () => {
  it('imports deduplicated jobs, feeds skill growth without double counting after promotion, generates greeting, and records application', async () => {
    await saveDiscoverySettings(TEST_USER_ID, {
      companyBlacklist: ['黑名单企业甲'],
      keywordBlacklist: ['外包'],
      excludeInactiveHr: true,
    });

    const firstImport = await importDiscoveredJobs(TEST_USER_ID, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          company: '前沿智能',
          title: '智能客服产品经理',
          salary: '25-35K',
          city: '深圳',
          hrActive: '刚刚活跃',
          url: 'https://www.zhipin.com/job_detail/q100.html?ka=test_param',
          jd: '岗位职责\n1. 负责智能客服坐席工作台设计。\n任职要求\n1. 精通 Kubernetes 容器编排。',
        },
        {
          company: '猎聘大厂示例',
          title: 'AI 应用产品经理',
          salary: '30-45K',
          city: '上海',
          hrActive: '今日活跃',
          url: 'https://www.liepin.com/job/lp200.shtml',
          jd: '任职要求\n1. 精通 Kubernetes 与企业级知识库搭建。',
        },
        {
          company: '黑名单企业甲',
          title: '忽略岗位',
          salary: '15-20K',
          url: 'https://www.zhipin.com/job_detail/blocked.html',
          jd: '任职要求\n1. 精通 SecretBlockedTool。',
        },
      ],
    });
    expect(firstImport.imported).toBe(3);
    expect(firstImport.filteredCount).toBe(1);

    // Re-importing the same URL with different tracking query params deduplicates instead of duplicating rows
    const secondImport = await importDiscoveredJobs(TEST_USER_ID, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          company: '前沿智能',
          title: '智能客服产品经理',
          salary: '25-35K',
          url: 'https://www.zhipin.com/job_detail/q100.html?ka=other_param',
          jd: '岗位职责\n1. 负责智能客服坐席工作台设计。\n任职要求\n1. 精通 Kubernetes 容器编排。',
        },
      ],
    });
    expect(secondImport.imported).toBe(0);
    expect(secondImport.updated).toBe(1);

    // Skill growth aggregates non-filtered discovered jobs
    const growthBefore = await listSkillGrowth(TEST_USER_ID);
    expect(growthBefore.discoveredCount).toBe(2);
    const k8s = growthBefore.skills.find((s) => s.skillName === 'Kubernetes');
    expect(k8s).toBeDefined();
    expect(k8s!.jobFrequency).toBe(2);
    // Blacklisted job skill must NOT pollute skill growth
    expect(growthBefore.skills.some((s) => s.skillName === 'SecretBlockedTool')).toBe(false);

    const listing = await listDiscoveredJobs(TEST_USER_ID);
    const bossJob = listing.items.find((i) => i.company === '前沿智能')!;
    const liepinJob = listing.items.find((i) => i.company === '猎聘大厂示例')!;
    expect(bossJob.matchScore).toBeGreaterThan(0);

    // Greeting generation (local de-AI fallback + Liepin app_preset hint)
    const bossGreet = await generateJobGreeting(TEST_USER_ID, bossJob.id);
    expect(bossGreet.mode).toBe('local');
    expect(bossGreet.greeting).toContain('前沿智能');
    expect(bossGreet.greeting).not.toMatch(/赋能|抓手|闭环|矩阵/);

    const liepinGreet = await generateJobGreeting(TEST_USER_ID, liepinJob.id);
    expect(liepinGreet.platformHint).toContain('猎聘');

    // Promote BOSS job to career_jobs (without double-counting in growth)
    const promoted = await promoteDiscoveredJobToJob(TEST_USER_ID, bossJob.id, { createDraft: true });
    expect(promoted.jobId).toBeTruthy();
    expect(promoted.draftId).toBeTruthy();

    const growthAfterPromote = await listSkillGrowth(TEST_USER_ID);
    expect(growthAfterPromote.discoveredCount).toBe(1); // Only the unpromoted Liepin job remains as discovered extra
    const k8sAfter = growthAfterPromote.skills.find((s) => s.skillName === 'Kubernetes');
    expect(k8sAfter?.jobFrequency).toBe(2);

    // Mark applied -> creates career_applications row with jobLink
    const applied = await markDiscoveredJobApplied(TEST_USER_ID, bossJob.id);
    expect(applied.applicationId).toBeTruthy();
    expect(applied.item.status).toBe('applied');

    // Quick blacklist recalculates filterReasons on existing discovered jobs
    await addCompanyToBlacklist(TEST_USER_ID, '猎聘大厂示例');
    const afterBlacklist = await listDiscoveredJobs(TEST_USER_ID);
    const updatedLiepin = afterBlacklist.items.find((i) => i.id === liepinJob.id)!;
    expect(updatedLiepin.filterReasons.some((r) => r.includes('公司黑名单'))).toBe(true);

    // Inline metadata editing backfills salary/city/experience/education & recalculates filters
    const patchedMeta = await updateDiscoveredJob(TEST_USER_ID, liepinJob.id, {
      salary: '35-50K·15薪',
      city: '上海·徐汇区',
      experience: '5-10年',
      education: '硕士',
    });
    expect(patchedMeta.salary).toBe('35-50K·15薪');
    expect(patchedMeta.city).toBe('上海·徐汇区');
    expect(patchedMeta.experience).toBe('5-10年');
    expect(patchedMeta.education).toBe('硕士');

    // Marking ignored is preserved across subsequent re-collections/imports
    await updateDiscoveredJob(TEST_USER_ID, liepinJob.id, { status: 'ignored' });
    await importDiscoveredJobs(TEST_USER_ID, {
      format: 'json',
      platform: 'liepin',
      json: [
        {
          company: '猎聘大厂示例',
          title: 'AI 应用产品经理',
          salary: '35-50K·15薪',
          url: 'https://www.liepin.com/job/lp200.shtml',
          jd: '任职要求\n1. 精通 Kubernetes 与企业级知识库搭建。',
        },
      ],
    });
    const afterReimport = await listDiscoveredJobs(TEST_USER_ID);
    const reimportedLiepin = afterReimport.items.find((i) => i.id === liepinJob.id)!;
    expect(reimportedLiepin.status).toBe('ignored');
  });

  it('renders a valid PDF into PNG and JPEG image resume buffers via mupdf', async () => {
    const mupdf = await import('mupdf');
    const pdfDoc = new mupdf.PDFDocument();
    const page1 = pdfDoc.addPage([0, 0, 595, 842], 0, pdfDoc.newDictionary(), '');
    pdfDoc.insertPage(-1, page1);
    const pdfBytes = Buffer.from(pdfDoc.saveToBuffer('compress').asUint8Array());
    pdfDoc.destroy();

    const png = await renderPdfToImage(pdfBytes, { format: 'png', scale: 1 });
    expect(png.pageCount).toBe(1);
    expect(png.bytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const jpg = await renderPdfToImage(pdfBytes, { format: 'jpg', scale: 1 });
    expect(jpg.bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });
});
