import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0141-test-${process.pid}-${Date.now()}`);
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
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerFinals, careerMasterRevisions } from '@/lib/db/schema-career';
import {
  importReferenceMaterials,
  listReferenceMaterials,
  updateReferenceMaterial,
} from './materials';
import { generateExperienceFromMaterials } from './optimizer/material-experience';
import { buildSections } from './render';
import {
  addExperienceToDraft,
  createJob,
  finalizeDraft,
  generateDraft,
  generateDraftProposals,
  getDraft,
  getMaster,
  listFinals,
  PlaceholderBlockingError,
  reviseDraft,
} from './service';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-v0141';
const STUB_MODEL = { specificationVersion: 'v1', provider: 'mock', modelId: 'mock-model' } as unknown as LanguageModel;
const MASTER_GROUP = '云帆数智｜产品经理｜2024.06–至今';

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
    text: '工单分派：协助梳理内部工单分类规则并记录常见错分场景。',
    tags: ['工单', '规则'],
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
    text: '周报看板：与数据团队对齐核心指标字段及口径说明。',
    tags: ['数据看板', '口径'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L3' }],
  },
];

describe('v0.14.1 material-to-experience generation & selective batch proposals', () => {
  let docPath = '';
  let verifiedMatId = '';
  let blueprintMatId = '';

  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    docPath = join(tempDir, 'company-agent-spec.md');
    writeFileSync(
      docPath,
      [
        '# 项目立项背景',
        '这是用于验证本地读取和切片的常规铺垫段落。'.repeat(12),
        '',
        '# 智能审批路由与人工兜底闸门',
        '设计多级审批路由规则表，当模型置信度低于 0.78 或触发金额红线时自动转入人工复核队列，沉淀驳回原因回归样本集。',
      ].join('\n'),
      'utf-8',
    );

    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0141 tester',
        email: 'v0141@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: '内部智能审批路由方案原档',
          sourceGroup: '公司项目资料',
          category: 'PRD',
          relPath: docPath,
          summary: '包含审批路由表、置信度阈值与人工复核机制。',
          domains: ['规则引擎', 'Agent'],
        },
        {
          title: '高阶 Multi-Agent 灰度评测蓝本',
          sourceGroup: '行业参考',
          category: '蓝本',
          summary: '包含黄金评测集、灰度策略与异常状态机。',
          contentSnippet: '标杆实践：命中率提升 35%，搭建黄金评测集与熔断机制。',
          domains: ['评测集', 'Multi-Agent'],
        },
      ],
    });
    const pool = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const vMat = pool.items.find((m) => m.title === '内部智能审批路由方案原档')!;
    const bMat = pool.items.find((m) => m.title === '高阶 Multi-Agent 灰度评测蓝本')!;
    verifiedMatId = vMat.id;
    blueprintMatId = bMat.id;
    await updateReferenceMaterial(TEST_USER_ID, verifiedMatId, { positioning: 'verified_work' });
    await updateReferenceMaterial(TEST_USER_ID, blueprintMatId, { positioning: 'domain_study' });
  });

  beforeEach(async () => {
    mockGenerateText.mockReset();
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0141 test',
    });
  });

  afterAll(() => {
    try {
      adapter.close();
    } catch {
      // ignore close error
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  it('1. generateExperienceFromMaterials 支持相关性切片、占位符检查与本地降级骨架', async () => {
    const fallbackOut = await generateExperienceFromMaterials({
      userId: TEST_USER_ID,
      materialIds: [verifiedMatId],
      section: '项目经历',
      orgHint: '智能审批助手项目',
      roleHint: 'AI 产品经理',
      rewriteDepth: 'enrich',
      allowLocalFallback: true,
    });
    expect(fallbackOut.usedModel).toBe(false);
    expect(fallbackOut.header).toContain('智能审批助手项目');
    expect(fallbackOut.bullets.length).toBeGreaterThanOrEqual(1);

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        header: '智能审批路由重构项目｜核心产品经理｜[建议核填时间: YYYY.MM–YYYY.MM]',
        summary: '结合公司审批原档与评测蓝本重构风控路由闭环',
        defenseTip: '真实参与过置信度阈值配置与人工复核队列规则，评测集回归流程结合参考蓝本设计。',
        bullets: [
          {
            text: '审批路由设计：梳理多级审批路由与置信度阈值 0.78，触发异常时自动转入人工复核队列。',
            reason: '对齐审批路由与异常兜底要求',
            elaboratedPoints: ['抽取原档置信度 0.78 人工闸门逻辑'],
            defenseTip: '详细说明人工队列分流触发条件',
          },
          {
            text: '评测回归闭环：搭建驳回样本黄金评测集并验证灰度准确率提升 [建议核填量级: XX%]。',
            reason: '补足评测闭环并标记待填量级',
            elaboratedPoints: ['嫁接蓝本黄金评测集机制', '待填指标：[建议核填量级: XX%]'],
            defenseTip: '说明样本集按驳回原因分类校准的方法',
          },
        ],
      }),
    });

    const aiOut = await generateExperienceFromMaterials({
      userId: TEST_USER_ID,
      model: STUB_MODEL,
      materialIds: [verifiedMatId, blueprintMatId],
      section: '项目经历',
      rewriteDepth: 'elevate',
      jdText: '负责智能审批 Agent 路由规则与黄金评测集建设',
      bulletCount: 2,
    });

    expect(aiOut.usedModel).toBe(true);
    expect(aiOut.bullets).toHaveLength(2);
    expect(aiOut.bullets[1].riskFlags.some((f) => f.code === 'placeholder_unfilled')).toBe(true);
    expect(aiOut.bullets[0].riskFlags.some((f) => f.code === 'external_metric_leak')).toBe(false);
  });

  it('2. addExperienceToDraft (draft_only) 可渲染、可编辑、拦截占位符、冻结并暴露 stretchCount', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '星河智造',
      title: 'AI 产品经理',
      jd: '1. 负责审批路由与人工兜底设计\n2. 负责黄金评测集建设',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, { pages: 0, allowModel: false });
    expect(draft).toBeTruthy();

    const addedRes = await addExperienceToDraft(TEST_USER_ID, draft!.id, {
      section: '项目经历',
      header: '智能审批路由重构项目｜核心产品经理｜2025.01–2025.05',
      bullets: [
        {
          text: '审批路由设计：设计置信度 0.78 人工复核闸门与驳回日志追踪。',
          elaboratedPoints: ['基于原档路由机制整理'],
          defenseTip: '围绕 0.78 阈值调参过程展开',
        },
        {
          text: '评测集回归：搭建黄金评测集并将准确率提升 [建议核填量级: XX%]。',
          elaboratedPoints: ['待核填准确率量级'],
          defenseTip: '聚焦 Badcase 分类规则',
        },
      ],
      rewriteDepth: 'elevate',
      usedMaterials: [
        { id: verifiedMatId, title: '内部智能审批路由方案原档', positioning: 'verified_work' },
      ],
      target: 'draft_only',
      expectedRevision: draft!.revision,
    });

    expect(addedRes.addedCount).toBe(2);
    expect(addedRes.draft?.overrides.added?.length).toBe(3); // 1 header + 2 bullets
    expect(addedRes.draft?.overrides.stretchLedger?.length).toBe(2);

    const sections = buildSections(
      [...addedRes.draft!.facts, ...((await import('./service')).manualFacts(addedRes.draft!.overrides))],
      addedRes.draft!.picks,
      job.title,
      addedRes.draft!.overrides,
    );
    const projectSec = sections.find((s) => s.type === 'projects');
    expect(projectSec).toBeTruthy();
    const projectItems = (projectSec!.content as { items: Array<{ name: string; highlights: string[] }> }).items;
    expect(projectItems.some((item) => item.name.includes('智能审批路由重构项目') && item.highlights.length === 2)).toBe(true);

    // Unfilled placeholder in added experience bullet MUST block finalization
    await expect(finalizeDraft(TEST_USER_ID, draft!.id, { confirmProvisional: false })).rejects.toThrow(
      PlaceholderBlockingError,
    );

    // Fix the placeholder in the manual bullet via edits
    const currentForEdit = await getDraft(TEST_USER_ID, draft!.id);
    const secondBulletId = currentForEdit!.overrides.added!.find((a) => a.text.includes('[建议核填量级'))!.id;
    const fixedDraft = await reviseDraft(
      TEST_USER_ID,
      draft!.id,
      {
        edits: {
          [secondBulletId]: '评测集回归：搭建驳回样本黄金评测集并在试点链路完成 Badcase 回归。',
        },
      },
      currentForEdit!.revision,
    );
    expect(fixedDraft?.picks.find((p) => p.factId === secondBulletId)?.text).toContain('Badcase 回归');

    // Finalize with confirmProvisional: true and verify frozen ledger + listFinals stretchCount
    const finalRes = await finalizeDraft(TEST_USER_ID, draft!.id, { confirmProvisional: true });
    const [finalRow] = await db.select().from(careerFinals).where(eq(careerFinals.id, finalRes.id));
    const frozenContent = finalRow.content as { stretchLedger?: unknown[] };
    expect(frozenContent.stretchLedger?.length).toBe(2);

    const finalsList = await listFinals(TEST_USER_ID);
    const matchedFinal = finalsList.find((f) => f.id === finalRes.id);
    expect(matchedFinal?.stretchCount).toBe(2);
  });

  it('3. addExperienceToDraft (master_and_draft) 写入母简历待核准变体、自动绑定素材并同步进草稿', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '青云智算',
      title: '大模型应用 PM',
      jd: '负责多 Agent 异常状态机设计',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, { pages: 0, allowModel: false });
    const newGroup = 'Multi-Agent 异常状态机专项｜产品负责人｜2025.02–2025.06';

    const res = await addExperienceToDraft(TEST_USER_ID, draft!.id, {
      section: '项目经历',
      header: newGroup,
      bullets: [
        {
          text: '状态机兜底：梳理超时熔断与人工接管状态流转规则。',
          elaboratedPoints: ['沉淀异常状态机设计'],
          defenseTip: '说明状态迁移边界与回滚方案',
        },
      ],
      rewriteDepth: 'enrich',
      usedMaterials: [
        { id: verifiedMatId, title: '内部智能审批路由方案原档', positioning: 'verified_work' },
      ],
      target: 'master_and_draft',
      provisionalInMaster: true,
      expectedRevision: draft!.revision,
    });

    expect(res.masterRevision).toBe(2);
    const latestMaster = await getMaster(TEST_USER_ID);
    const provisionalFacts = (latestMaster?.facts as Fact[]).filter((f) => f.group === newGroup);
    expect(provisionalFacts.length).toBe(2);
    expect(provisionalFacts.every((f) => f.provisional === true && f.confirmed === false)).toBe(true);

    // Material linkedGroups auto-bound to newGroup
    const pool = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const updatedMat = pool.items.find((m) => m.id === verifiedMatId)!;
    expect(updatedMat.linkedGroups).toContain(newGroup);

    // Draft synced & pinned new bullet + recorded stretchLedger
    const latestDraft = await getDraft(TEST_USER_ID, draft!.id);
    expect(latestDraft?.picks.some((p) => p.text.includes('超时熔断'))).toBe(true);
    expect(latestDraft?.overrides.stretchLedger?.some((s) => s.group === newGroup)).toBe(true);
  });

  it('4. generateDraftProposals batch 模式支持仅对多选 factIds 子集生成提案', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '远景数据',
      title: '数据产品经理',
      jd: '1. 负责周报指标口径标准化\n2. 负责工单流程优化',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, { pages: 0, allowModel: false });

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify([
        {
          factId: 'fact-b2',
          requirementId: job.requirements[0]?.id,
          text: '指标治理：统一周报核心指标计算口径并与研发联调字段校验规范。',
          reason: '精准贴合数据口径要求',
          elaboratedPoints: ['补充口径校验规范描述'],
        },
      ]),
    });

    const out = await generateDraftProposals(
      TEST_USER_ID,
      draft!.id,
      {
        mode: 'batch',
        factIds: ['fact-b2'],
        rewriteDepth: 'enrich',
      },
      STUB_MODEL,
    );

    expect(out.generated).toHaveLength(1);
    expect(out.generated[0].factId).toBe('fact-b2');
  });

  it('5. 跨素材综合编排：4 份素材生成 3 条按闭环维度融合的要点，1 份素材也能生成 3 条骨架', async () => {
    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          id: 'mat-synth-3',
          title: '客户现场调研纪要',
          sourceGroup: '项目资料',
          summary: '整理现场搬运节拍与安全护栏需求。',
          positioning: 'verified_work',
        },
        {
          id: 'mat-synth-4',
          title: '上位机异常恢复流程',
          sourceGroup: '项目资料',
          summary: '梳理急停复位、任务续传与降级状态机。',
          positioning: 'verified_work',
        },
      ],
    });
    const allPool = await listReferenceMaterials(TEST_USER_ID, { limit: 30 });
    const synthIds = [
      verifiedMatId,
      blueprintMatId,
      allPool.items.find((m) => m.externalId === 'mat-synth-3')!.id,
      allPool.items.find((m) => m.externalId === 'mat-synth-4')!.id,
    ];

    const fallback4 = await generateExperienceFromMaterials({
      userId: TEST_USER_ID,
      materialIds: synthIds,
      section: '项目经历',
      bulletCount: 3,
      allowLocalFallback: true,
    });
    expect(fallback4.usedModel).toBe(false);
    expect(fallback4.bullets).toHaveLength(3);
    expect(fallback4.bullets[0].text.startsWith('需求与场景定义：')).toBe(true);
    expect(fallback4.bullets[1].text.startsWith('方案架构与规则边界：')).toBe(true);
    expect(fallback4.bullets[2].text.startsWith('落地验证与验收复盘：')).toBe(true);
    expect(fallback4.bullets[0].elaboratedPoints.length).toBeGreaterThanOrEqual(2);

    const fallback1 = await generateExperienceFromMaterials({
      userId: TEST_USER_ID,
      materialIds: [verifiedMatId],
      section: '项目经历',
      bulletCount: 3,
      allowLocalFallback: true,
    });
    expect(fallback1.bullets).toHaveLength(3);

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        header: '具身智能调度系统｜产品经理｜[建议核填时间: YYYY.MM–YYYY.MM]',
        summary: '跨 4 份素材融合形成完整项目闭环',
        bullets: [
          {
            text: '需求与场景定义：综合现场调研与审批路由需求，明确节拍与人工闸门边界。',
            reason: '融合多份素材需求维度',
            elaboratedPoints: ['综合引用《内部智能审批路由方案原档》《客户现场调研纪要》'],
          },
        ],
      }),
    });
    await generateExperienceFromMaterials({
      userId: TEST_USER_ID,
      model: STUB_MODEL,
      materialIds: synthIds,
      section: '项目经历',
      bulletCount: 3,
    });
    const lastPrompt = String(mockGenerateText.mock.calls.at(-1)?.[0]?.prompt ?? '');
    expect(lastPrompt).toContain('跨素材综合融合成 1 段完整经历');
    expect(lastPrompt).toContain('严禁“每份素材对应写 1 条要点”');
  });
});
