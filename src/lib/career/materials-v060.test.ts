import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v060-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

vi.mock('@/lib/pdf/generate-pdf', () => ({
  generatePdf: vi.fn(async () => Buffer.from('%PDF-1.4\n%stub')),
}));

vi.mock('./pdf', () => ({
  countPdfPages: vi.fn(async () => 1),
}));

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerDrafts, careerMasterRevisions, careerSkillsGrowth } from '@/lib/db/schema-career';
import { desc, eq } from 'drizzle-orm';
import { importDiscoveredJobs } from './discovery';
import {
  deleteTargetDirection,
  getReferenceMaterialById,
  importReferenceMaterials,
  internalizeMaterialToMaster,
  listReferenceMaterials,
  listTargetDirections,
  recommendMaterialsForTarget,
  resolveMaterialLocalPath,
  sendMaterialToGrowth,
  upsertTargetDirection,
} from './materials';
import { saveCareerProfileWithCascade } from './matching/profile-cascade';
import { createJob, generateDraft } from './service';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-materials-v060';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-v060-1',
    section: '工作经历',
    group: '测试物流科技｜业务产品专员｜2025.07–2026.06',
    block: '测试物流科技｜业务产品专员｜2025.07–2026.06',
    kind: 'header',
    text: '测试物流科技｜业务产品专员｜2025.07–2026.06',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: '第 1 行' }],
  },
  {
    id: 'fact-v060-2',
    section: '工作经历',
    group: '测试物流科技｜业务产品专员｜2025.07–2026.06',
    block: '测试物流科技｜业务产品专员｜2025.07–2026.06',
    kind: 'bullet',
    text: '主导结算对账与指标看板规则设计，通过确定性校验与人工复核闸门实现明细汇总零差额。',
    tags: ['B端', '结算', '看板'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: '第 2 行' }],
  },
];

describe('v0.6.0 target directions, reference materials & learning superposition', () => {
  beforeAll(async () => {
    await dbReady;
    await db.insert(users).values({
      id: TEST_USER_ID,
      email: 'v060@example.test',
      name: 'v060 Tester',
      authType: 'local',
    });
    await db.insert(careerMasterRevisions).values({
      id: 'rev-v060-1',
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'initial',
    });
  });

  afterAll(async () => {
    await adapter.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('seeds 5 built-in PM directions, supports custom direction CRUD, and protects built-ins', async () => {
    const initial = await listTargetDirections(TEST_USER_ID);
    expect(initial).toHaveLength(5);
    expect(initial.map((d) => d.key)).toEqual(['ai_pm', 'embodied_pm', 'b2b_pm', 'b2c_pm', 'hardware_pm']);

    const custom = await upsertTargetDirection(TEST_USER_ID, {
      name: '智能座舱产品经理',
      focusKeywords: ['座舱', '语音交互', '多模态'],
      prioritySkills: ['HMI设计', '车载ASR评测'],
      pitchHint: '强调车载语义交互与安全接管',
    });
    expect(custom.builtin).toBe(false);
    expect(custom.confirmed).toBe(true);

    const updated = await upsertTargetDirection(TEST_USER_ID, {
      id: custom.id,
      pitchHint: '更新后的车载座舱策略提示',
    });
    expect(updated.pitchHint).toBe('更新后的车载座舱策略提示');

    await expect(deleteTargetDirection(TEST_USER_ID, initial[0].id)).rejects.toThrow(/内置预设/);
    await deleteTargetDirection(TEST_USER_ID, custom.id);
    const afterDelete = await listTargetDirections(TEST_USER_ID);
    expect(afterDelete).toHaveLength(5);
  });

  it('imports reference materials into an isolated pool without touching master revisions', async () => {
    const res1 = await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          id: 'mat_emb_1',
          source_group: '具身智能与机器人项目',
          category: '产品架构与功能规划',
          title: '轮式双臂具身机器人本体功能清单与四级安全防线',
          summary: '覆盖双7轴机械臂、4自由度折叠腰、ZMP动态倾覆与IMU硬件断电兜底。',
          pm_tracks: ['具身智能', '硬件产品'],
          domains: ['具身智能与自动化设备'],
          value_score: 94,
          rel_path: 'robot_function_list.md',
        },
        {
          id: 'mat_ai_1',
          source_group: '企业知识库KMS',
          category: '产品AI专题',
          title: '转运小智与AI问数口径护栏实战',
          summary: '通过指标字典、确定性SQL校验与人工确认闸门，降低大模型问数幻觉。',
          pm_tracks: ['AI产品', 'B端软件'],
          domains: ['Agent与大模型', '数据BI与AI问数'],
          value_score: 91,
          rel_path: 'kms/443414476',
        },
        {
          id: 'mat_c2c_1',
          source_group: '企业知识库KMS',
          category: '产品实战案例',
          title: 'C端子母件查单体验重构——更易查·多触点·好管理',
          summary: '重构多件场景的面客端查询链路与异常信息触达闭环。',
          pm_tracks: ['C端软件'],
          domains: ['C端体验与营销增长'],
          value_score: 88,
          rel_path: 'kms/421916375',
        },
      ],
    });

    expect(res1.imported).toBe(3);

    // Repeat import updates existing pool items without duplicating rows
    const res2 = await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          id: 'mat_ai_1',
          title: '转运小智与AI问数口径护栏实战',
          summary: '更新后的摘要：增加RAG评测与人工复核策略。',
          pm_tracks: ['AI产品', 'B端软件'],
          value_score: 95,
        },
      ],
    });
    expect(res2.imported).toBe(0);
    expect(res2.updated).toBe(1);

    const list = await listReferenceMaterials(TEST_USER_ID);
    expect(list.total).toBe(3);
    expect(list.items.every((m) => m.status === 'pool')).toBe(true);

    // Master revision remains strictly untouched at revision 1 with 2 facts
    const revs = await db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    expect(revs).toHaveLength(1);
    expect((revs[0].facts as Fact[])).toHaveLength(2);
  });

  it('recommends target-aligned materials for embodied_pm vs ai_pm and concrete job JD', async () => {
    const embRec = await recommendMaterialsForTarget(TEST_USER_ID, { directionId: 'embodied_pm', limit: 5 });
    expect(embRec.recommendations[0].material.externalId).toBe('mat_emb_1');
    expect(embRec.recommendations[0].matchReasons.some((r) => r.includes('具身智能'))).toBe(true);

    const job = await createJob(TEST_USER_ID, {
      company: '某大模型科技',
      title: 'AI数据产品经理',
      jd: '负责企业ChatBI问数与Agent工作流落地，要求熟悉RAG评测、指标口径治理及防幻觉护栏设计。',
    });

    const aiRec = await recommendMaterialsForTarget(TEST_USER_ID, {
      directionId: 'ai_pm',
      jobId: job.id,
      limit: 5,
    });
    expect(aiRec.recommendations[0].material.externalId).toBe('mat_ai_1');
    expect(aiRec.recommendations[0].matchReasons.some((r) => r.includes('RAG') || r.includes('AI产品'))).toBe(true);
  });

  it('superimposes learning -> master fact internalization -> draft skill_fusion proposals', async () => {
    const list = await listReferenceMaterials(TEST_USER_ID, { track: '具身智能' });
    const embMat = list.items[0];
    expect(embMat).toBeDefined();

    const job = await createJob(TEST_USER_ID, {
      company: '某具身机器人公司',
      title: '具身智能产品经理',
      jd: '负责双臂移动操作机器人本体功能定义、ZMP/IMU安全冗余及仿真数采闭环规划。',
    });
    const generated = await generateDraft(TEST_USER_ID, job.id, { pages: 1 });

    const learnRes = await sendMaterialToGrowth(TEST_USER_ID, embMat.id, {
      targetJobIds: [job.id],
      directionName: '具身智能产品经理',
      generatePlan: false,
    });
    expect(learnRes.skillId).toBeTruthy();
    expect(learnRes.learningPlan).toContain('Q1.');

    const intRes = await internalizeMaterialToMaster(TEST_USER_ID, embMat.id, {
      text: '系统梳理轮式双臂具身机器人本体功能清单，定义双7轴臂、4DoF折叠腰及机械硬限位/ZMP/IMU断电四级安全防线架构。',
      positioning: 'portfolio_case',
      section: '项目经历',
      delivery: 'prototype',
      applyDraftIds: [generated.draft.id],
    });

    expect(intRes.masterRevision).toBe(2);
    expect(intRes.material.status).toBe('internalized');
    expect(intRes.material.positioning).toBe('portfolio_case');
    expect(intRes.applyResults).toHaveLength(1);
    expect(intRes.applyResults[0].proposalCount).toBeGreaterThan(0);

    const [latestRev] = await db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, TEST_USER_ID))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1);
    const facts = latestRev.facts as Fact[];
    expect(facts.some((f) => f.id === intRes.factId && f.text.includes('产品方案作品集'))).toBe(true);

    const [skillRow] = await db
      .select()
      .from(careerSkillsGrowth)
      .where(eq(careerSkillsGrowth.id, intRes.skillId))
      .limit(1);
    expect(skillRow.status).toBe('mastered');

    const [updatedDraft] = await db
      .select()
      .from(careerDrafts)
      .where(eq(careerDrafts.id, generated.draft.id))
      .limit(1);
    const overrides = (updatedDraft.overrides as { proposals?: Array<{ style: string; status: string }> }) ?? {};
    const proposals = overrides.proposals ?? [];
    expect(proposals.some((p) => p.style === 'skill_fusion' && p.status === 'pending')).toBe(true);
  });

  it('v0.12.0: supports single material lookup, built-in direction keyword edits, inferredBaseDir, profile primary linkage, and discoveredJobId recommendations', async () => {
    const list = await listReferenceMaterials(TEST_USER_ID);
    const one = await getReferenceMaterialById(TEST_USER_ID, list.items[0].id);
    expect(one?.id).toBe(list.items[0].id);
    expect(await getReferenceMaterialById(TEST_USER_ID, 'non-existent-id')).toBeNull();

    // Editing a built-in direction's focusKeywords & prioritySkills works cleanly
    const dirs = await listTargetDirections(TEST_USER_ID);
    const aiDir = dirs.find((d) => d.key === 'ai_pm')!;
    const editedBuiltin = await upsertTargetDirection(TEST_USER_ID, {
      id: aiDir.id,
      focusKeywords: [...aiDir.focusKeywords, 'MCP协议'],
      prioritySkills: [...aiDir.prioritySkills, '评测集构建'],
    });
    expect(editedBuiltin.focusKeywords).toContain('MCP协议');
    expect(editedBuiltin.prioritySkills).toContain('评测集构建');

    // CareerProfile primaryDirectionKey drives default direction when directionId is omitted
    await saveCareerProfileWithCascade(
      TEST_USER_ID,
      { primaryDirectionKey: 'b2c_pm' },
      { syncDirectionConfirm: false },
    );
    const recDefault = await recommendMaterialsForTarget(TEST_USER_ID, { limit: 3 });
    expect(recDefault.direction?.key).toBe('b2c_pm');
    expect(recDefault.recommendations[0].material.externalId).toBe('mat_c2c_1');

    // Recommending against a discovered job works cleanly without promoting it first
    const importedDisc = await importDiscoveredJobs(TEST_USER_ID, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: 'disc-ai-mat-1',
          company: '测试智能公司',
          title: 'RAG 与 AI 问数产品经理',
          salary: '30-45K',
          city: '深圳',
          jd: '负责企业指标字典、确定性 SQL 校验与 RAG 评测护栏搭建，减少问数幻觉。',
        },
      ],
    });
    const discJobId = importedDisc.items[0].id;
    const recDisc = await recommendMaterialsForTarget(TEST_USER_ID, {
      directionId: 'ai_pm',
      discoveredJobId: discJobId,
      limit: 5,
    });
    expect(recDisc.job?.source).toBe('discovered');
    expect(recDisc.recommendations[0].material.externalId).toBe('mat_ai_1');

    // Importing a local JSON index infers the ancestor root containing rel_path attachments
    const rootDir = join(tempDir, 'materials-root');
    const subDir = join(rootDir, 'nested', 'pool');
    const attachDir = join(rootDir, 'kb');
    mkdirSync(subDir, { recursive: true });
    mkdirSync(attachDir, { recursive: true });
    writeFileSync(join(attachDir, 'case.md'), '# case', 'utf8');
    const indexPath = join(subDir, 'index.json');
    writeFileSync(
      indexPath,
      JSON.stringify([
        {
          id: 'mat_local_infer_1',
          title: '本地挂载样例文档',
          rel_path: join('kb', 'case.md'),
          pm_tracks: ['AI产品'],
        },
      ]),
      'utf8',
    );
    const localImport = await importReferenceMaterials(TEST_USER_ID, { filePath: indexPath });
    expect(localImport.imported).toBe(1);
    expect(localImport.inferredBaseDir).toBe(rootDir);

    // JSON index with positioning, status, and relative .md copies slices into portable career-materials
    const portableDir = join(tempDir, 'portable-index');
    const sliceDir = join(portableDir, 'slices');
    mkdirSync(sliceDir, { recursive: true });
    writeFileSync(join(sliceDir, 'project-spec.md'), '# 示例客户场景\n\n窄过道轮式双臂搬运规格说明与人工兜底机制。', 'utf8');
    const richIndexPath = join(portableDir, 'sample_index.json');
    writeFileSync(
      richIndexPath,
      JSON.stringify({
        items: [
          {
            id: 'mat_rich_portable_1',
            title: '窄过道搬运方案示例',
            positioning: 'verified_work',
            status: 'shortlisted',
            rel_path: 'slices/project-spec.md',
            pm_tracks: ['具身智能'],
          },
        ],
      }),
      'utf8',
    );
    const richRes = await importReferenceMaterials(TEST_USER_ID, { filePath: richIndexPath });
    expect(richRes.imported).toBe(1);
    const refreshedPool = await listReferenceMaterials(TEST_USER_ID, { search: '窄过道搬运方案示例', limit: 10 });
    const importedMat = refreshedPool.items.find((m) => m.externalId === 'mat_rich_portable_1')!;
    expect(importedMat).toBeTruthy();
    expect(importedMat.positioning).toBe('verified_work');
    expect(importedMat.status).toBe('shortlisted');
    expect(importedMat.relPath.startsWith('career-materials/')).toBe(true);
    const resolvedLocal = resolveMaterialLocalPath(importedMat.relPath);
    expect(resolvedLocal).toBeTruthy();
    expect(existsSync(resolvedLocal!)).toBe(true);
    expect(readFileSync(resolvedLocal!, 'utf8')).toContain('窄过道轮式双臂搬运规格说明');
  });
});
