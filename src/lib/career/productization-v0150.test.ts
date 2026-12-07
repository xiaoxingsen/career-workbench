import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0150-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { eq } from 'drizzle-orm';
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  careerJobs,
  careerMasterRevisions,
  careerReferenceMaterials,
  careerTargetDirections,
} from '@/lib/db/schema-career';
import {
  applyMaterialBindingsToMaster,
  applyRolePackDirections,
  autoDeriveDirectionsFromMaster,
  BUILTIN_DIRECTION_PRESETS,
  getDirectionEvidenceGuide,
  recommendMaterialBindingsForMaster,
  recommendMaterialsForTarget,
  resolveMaterialLocalPath,
  ROLE_PACK_PRESETS,
  uploadDocumentMaterials,
} from './materials';
import { extractRelevantMaterialSnippet } from './optimizer/context';
import { createJob } from './service';
import type { Fact } from './types';

const TEST_USER = 'test-user-v0150';

const BACKEND_GROUP = '晨星智联｜后端研发工程师｜2023.04–至今';
const ANALYTICS_GROUP = '星河数据平台｜数据工具项目｜2022.05–2023.02';

const SAMPLE_MASTER_FACTS: Fact[] = [
  {
    id: 'v0150-intent',
    section: '求职意向',
    group: '求职意向',
    block: '求职意向',
    kind: 'field',
    text: '意向岗位：后端研发工程师 / Go 微服务架构',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'resume.md', location: 'L1' }],
  },
  {
    id: 'v0150-h1',
    section: '工作经历',
    group: BACKEND_GROUP,
    block: BACKEND_GROUP,
    kind: 'header',
    text: BACKEND_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'resume.md', location: 'L2' }],
    entry: {
      org: '晨星智联',
      title: '后端研发工程师',
      start: '2023.04',
      end: '至今',
      current: true,
    },
  },
  {
    id: 'v0150-b1',
    section: '工作经历',
    group: BACKEND_GROUP,
    block: BACKEND_GROUP,
    kind: 'bullet',
    text: '订单与清分中心：基于 Go、Kafka 和 Redis 搭建高并发订单状态机与对账服务。',
    tags: ['Go', 'Kafka', 'Redis', '对账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'resume.md', location: 'L3' }],
  },
  {
    id: 'v0150-h2',
    section: '项目经历',
    group: ANALYTICS_GROUP,
    block: ANALYTICS_GROUP,
    kind: 'header',
    text: ANALYTICS_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'resume.md', location: 'L4' }],
    entry: {
      org: '星河数据平台',
      title: '数据工具开发',
      start: '2022.05',
      end: '2023.02',
      current: false,
    },
  },
  {
    id: 'v0150-b2',
    section: '项目经历',
    group: ANALYTICS_GROUP,
    block: ANALYTICS_GROUP,
    kind: 'bullet',
    text: '指标校验模块：用 Python 与 SQL 完成离线报表稽核并设置异常告警阈值。',
    tags: ['Python', 'SQL'],
    confirmed: true,
    delivery: 'pilot',
    numbers: [],
    sources: [{ file: 'resume.md', location: 'L5' }],
  },
];

describe('v0.15.0 productization, role packs & smart material auto-recommend', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER,
        email: 'v0150@example.com',
        authType: 'local',
        name: '林致远',
      })
      .onConflictDoNothing();
  });

  afterAll(() => {
    adapter.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, TEST_USER));
    await db.delete(careerTargetDirections).where(eq(careerTargetDirections.userId, TEST_USER));
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER));
    await db.delete(careerJobs).where(eq(careerJobs.userId, TEST_USER));
  });

  it('1. de-personalizes builtin presets while keeping core evidence guide invariants', () => {
    const allPitch = BUILTIN_DIRECTION_PRESETS.map((p) => p.pitchHint).join('\n');
    expect(allPitch).not.toContain('9步计价');
    expect(allPitch).not.toContain('物流作业场景认知');
    expect(allPitch).not.toContain('软硬件集成售前经验');

    expect(getDirectionEvidenceGuide('b2b_pm')).toContain('节点');
    expect(ROLE_PACK_PRESETS.map((p) => p.key)).toEqual([
      'pm',
      'engineering',
      'data_ai',
      'operations',
      'general',
    ]);
  });

  it('2. applies role packs and auto-derives matching directions from master resume', async () => {
    const applied = await applyRolePackDirections(TEST_USER, 'engineering');
    expect(applied.packKey).toBe('engineering');
    const enabledNames = applied.directions.filter((d) => d.enabled).map((d) => d.name);
    expect(enabledNames).toContain('后端 / 架构研发工程师');
    expect(enabledNames).not.toContain('具身智能产品经理');

    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER,
      revision: 1,
      facts: SAMPLE_MASTER_FACTS,
      conflicts: [],
      note: '测试底稿',
    });

    const derived = await autoDeriveDirectionsFromMaster(TEST_USER);
    expect(derived.derived.length).toBeGreaterThanOrEqual(1);
    expect(derived.derived[0].name).toContain('后端');
    expect(derived.derived[0].focusKeywords.some((k) => /Go|Kafka|Redis/i.test(k))).toBe(true);
  });

  it('3. uploads project markdown/text into portable career-materials dir and slices relevant paragraphs', async () => {
    const longProjectDoc = [
      '# 晨星智联订单清分架构复盘',
      '',
      '## 团队文化建设与周会制度',
      '每周五组织跨组技术分享，整理新人入职指南文档与值班排班表格，保证团队日常沟通顺畅并持续推进办公规范化整理与例会纪要归档。',
      '',
      '## 办公环境与设备采购记录',
      '测试机房新增两台压测服务器并完成内网权限备案，同时同步更新部门资产登记台账、工位分配清单以及季度行政物资申领流程说明。',
      '',
      '## 高并发对账幂等与异常兜底规则',
      '在晨星智联订单清分中心中，针对 Kafka 消息乱序与重复投递问题，基于 Redis 分布式锁与状态机流转表设计两阶段幂等校验，异常单自动落入补偿队列并触发对账告警，保障高并发场景数据零差额。',
      '',
      '## 员工团建与季度培训计划',
      '制定新季度技术书籍共读清单、跨团队徒步活动方案及年度体检安排通知，确保团队工作与生活平衡并提升日常协作氛围与跨部门信任度。',
    ].join('\n');

    const res = await uploadDocumentMaterials(TEST_USER, [
      {
        filename: '晨星智联-订单清分周报复盘.md',
        bytes: Buffer.from(longProjectDoc, 'utf8'),
        positioning: 'verified_work',
        org: '晨星智联',
      },
      {
        title: '行业RAG与多Agent评测体系拆解',
        text: '总结大型知识库场景下的 RAG 混合检索、重排策略、黄金评测集构建与幻觉拦截人工闸门设计方案。',
        positioning: 'domain_study',
      },
    ]);

    expect(res.imported).toBe(2);
    const starDoc = res.items.find((m) => m.title.includes('晨星智联'));
    expect(starDoc).toBeDefined();
    expect(starDoc!.relPath).toMatch(/^career-materials\/.+\.md$/);
    const resolved = resolveMaterialLocalPath(starDoc!.relPath);
    expect(resolved).toBeTruthy();
    expect(existsSync(resolved!)).toBe(true);

    const sliced = extractRelevantMaterialSnippet({
      relPath: starDoc!.relPath,
      queryText: 'Kafka 消息 幂等 状态机 对账 异常 补偿',
      maxChars: 220,
    });
    expect(sliced).toContain('Kafka');
    expect(sliced).toContain('幂等');
    expect(sliced).not.toContain('办公环境');
  });

  it('4. recommends & batch-binds materials to master experiences and recommends per manual job', async () => {
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER,
      revision: 1,
      facts: SAMPLE_MASTER_FACTS,
      conflicts: [],
      note: '测试底稿',
    });

    const uploaded = await uploadDocumentMaterials(TEST_USER, [
      {
        title: '晨星智联高并发对账状态机PRD',
        text: '晨星智联后端订单清分系统重构：使用 Go、Kafka 与 Redis 实现分布式锁账幂等校验与跨组织对账异常处理。',
        positioning: 'unassigned',
        org: '晨星智联',
      },
      {
        title: '行业电商清分系统高阶容灾架构研究',
        text: '行业参考案例：解析大型交易清分系统状态机、灰度演练与高并发对账监控方法论。',
        positioning: 'unassigned',
      },
    ]);

    const strictRec = await recommendMaterialBindingsForMaster(TEST_USER, { strictness: 'strict' });
    const balancedRec = await recommendMaterialBindingsForMaster(TEST_USER, { strictness: 'balanced' });
    const broadRec = await recommendMaterialBindingsForMaster(TEST_USER, { strictness: 'broad' });

    const backendBalanced = balancedRec.groups.find((g) => g.group === BACKEND_GROUP);
    expect(backendBalanced).toBeDefined();
    expect(backendBalanced!.candidates.length).toBeGreaterThanOrEqual(1);

    const topCand = backendBalanced!.candidates[0];
    expect(topCand.material.title).toContain('晨星智联');
    expect(topCand.suggestedPositioning).toBe('verified_work');
    expect(topCand.defaultChecked).toBe(true);

    expect(broadRec.totalRecommendedCount).toBeGreaterThanOrEqual(strictRec.totalRecommendedCount);

    await applyMaterialBindingsToMaster(TEST_USER, [
      {
        materialId: topCand.material.id,
        addGroups: [BACKEND_GROUP],
        positioning: topCand.suggestedPositioning,
      },
    ]);

    // Already bound group should not keep appearing as unbound recommendation
    const afterRec = await recommendMaterialBindingsForMaster(TEST_USER, {
      strictness: 'balanced',
      targetGroup: BACKEND_GROUP,
    });
    expect(afterRec.groups[0].existingLinkedCount).toBe(1);
    expect(
      afterRec.groups[0].candidates.some((c) => c.material.id === topCand.material.id),
    ).toBe(false);

    // Manually created job should immediately get job-aware recommendations
    const starMat = uploaded.items.find((m) => m.title.includes('晨星智联'));
    expect(starMat).toBeDefined();
    const job = await createJob(TEST_USER, {
      company: '风行科技',
      title: '资深 Go 后端研发工程师',
      jd: '负责订单清分与分布式状态机开发，熟练使用 Go、Kafka、Redis 与高并发对账幂等架构设计。',
    });
    const jobRecs = await recommendMaterialsForTarget(TEST_USER, { jobId: job.id, limit: 6 });
    expect(jobRecs.job?.id).toBe(job.id);
    expect(jobRecs.recommendations.length).toBeGreaterThanOrEqual(1);
    expect(jobRecs.recommendations[0].material.id).toBe(starMat!.id);
  });
});
