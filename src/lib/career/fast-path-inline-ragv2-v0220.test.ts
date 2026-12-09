import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0220-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

const mockGenerateText = vi.hoisted(() => vi.fn());
const mockStreamText = vi.hoisted(() => vi.fn());

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
    streamText: mockStreamText,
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
import {
  careerDrafts,
  careerJobs,
  careerMasterRevisions,
  careerRagChunks,
  careerReferenceMaterials,
} from '@/lib/db/schema-career';
import { importReferenceMaterials, listReferenceMaterials } from './materials';
import { composeTailoredResumeForDraft } from './optimizer/holistic-composer';
import { runInlineResumeEdit } from './optimizer/inline-editor';
import { parseRankLlmPermutation, rerankWithRankLlm } from './optimizer/rag-reranker';
import { runResumeAgentTurn } from './optimizer/resume-agent';
import { extractPartialJsonStringField } from './optimizer/stream-runner';
import { ensureVaultRagIndex, retrieveVaultRagChunks } from './optimizer/vault-rag';
import type { ResumeSection } from './render';
import { createJob, generateDraft, getDraft, updateDraftAgentPrefs } from './service';
import type { Fact } from './types';

const TEST_USER_ID = 'test-user-v0220';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'deepseek',
  modelId: 'deepseek-chat',
} as unknown as LanguageModel;

const WORK_GROUP = '安迅物流｜物流产品经理｜2023.03–至今';
const EDU_GROUP = '中南大学｜交通运输工程 硕士｜2020.09–2023.06';

const LOCKED_BULLET_TEXT =
  '异常挂账闭环：重构跨渠道日切核销 5 态流转规则，消除跨零点错账回滚故障。';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '姓名：周明远',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-summary-1',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '3 年智慧物流与多智能体调度产品经验，负责站内自动派单与异常核销系统。',
    tags: ['调度', 'AI Agent'],
    confirmed: true,
    delivery: 'live',
    numbers: ['3'],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-work-1-hdr',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'header',
    text: WORK_GROUP,
    tags: ['物流', '调度'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    entry: {
      org: '安迅物流',
      title: '物流产品经理',
      start: '2023.03',
      end: '至今',
      current: true,
    },
    sources: [{ file: 'master.md', location: 'L3' }],
  },
  {
    id: 'fact-work-1-a',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: LOCKED_BULLET_TEXT,
    tags: ['清分', '异常'],
    confirmed: true,
    delivery: 'live',
    numbers: ['5'],
    sources: [{ file: 'master.md', location: 'L4' }],
  },
  {
    id: 'fact-work-1-b',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: '站内排班：设计多车队运力动态匹配后台并落地月结汇总。',
    tags: ['调度'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L5' }],
  },
  {
    id: 'fact-edu-1',
    section: '教育背景',
    group: EDU_GROUP,
    block: EDU_GROUP,
    kind: 'field',
    text: EDU_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
];

function makeStreamResult(rawOrPayload: unknown, reasoning = '快速执行完成。') {
  const text = typeof rawOrPayload === 'string' ? rawOrPayload : JSON.stringify(rawOrPayload);
  return {
    fullStream: (async function* () {
      yield { type: 'reasoning-delta', id: 'r0', text: reasoning };
      yield { type: 'text-delta', id: 't0', text: text.slice(0, 64) };
      yield { type: 'text-delta', id: 't0', text: text.slice(64) };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 800, outputTokens: 180 },
      };
    })(),
    totalUsage: Promise.resolve({ inputTokens: 800, outputTokens: 180 }),
  };
}

describe('v0.22.0: 4-Tier Fast Routing, Inline Micro-Edit + Lock Guard & RAG v2 with RankLLM', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0220 tester',
        email: 'v0220@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    mockGenerateText.mockReset();
    mockStreamText.mockReset();
    await db.delete(careerRagChunks).where(eq(careerRagChunks.userId, TEST_USER_ID));
    await db.delete(careerDrafts).where(eq(careerDrafts.userId, TEST_USER_ID));
    await db.delete(careerJobs).where(eq(careerJobs.userId, TEST_USER_ID));
    await db.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, TEST_USER_ID));
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));

    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0220 test',
    });
  });

  afterAll(async () => {
    await adapter.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Tier 0 确定性快路径：换模板/切文风/问尺度区别执行 0 次模型调用', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '极智嘉',
      title: 'AI Agent 调度产品经理',
      jd: '负责多智能体任务编排、Golden Set 评测与异常人工复核。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    // A. Asking difference between synthesis scales -> 0 LLM calls
    const helpRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '稳健写实和深度重构有什么区别？',
      model: STUB_MODEL,
    });
    expect(mockStreamText).not.toHaveBeenCalled();
    expect(helpRes.message.executionTier).toBe('tier0_deterministic');
    expect(helpRes.message.content).toContain('稳健写实');
    expect(helpRes.mutatedResume).toBe(false);

    // B. Switching template + PM style -> 0 LLM calls
    const switchRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '把模板换成极致紧凑，文风换成 AI 评测闭环',
      model: STUB_MODEL,
    });
    expect(mockStreamText).not.toHaveBeenCalled();
    expect(switchRes.message.executionTier).toBe('tier0_deterministic');
    expect(switchRes.draft.template).toBe('compact');
    expect(switchRes.draft.overrides.agentSession?.promptPackId).toBe('pm_ai_eval');
    expect(switchRes.message.settingsChanged?.some((s) => s.includes('模板'))).toBe(true);
    expect(switchRes.message.settingsChanged?.some((s) => s.includes('PM 文风'))).toBe(true);
  });

  it('2. Tier 1 纯追问流式直出 & JSON 流式正文实时抽取 & 侧栏引用单条微调', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '云起智能',
      title: '高级 AI 产品经理',
      jd: '负责 RAG 知识检索、Badcase 归因与多轮工具调用架构设计。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });
    await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });

    // Live reply extractor extracts unescaped partial Markdown while JSON is still streaming
    const partialJson = '{"action":"respond_only","replyMarkdown":"第一行分析：\\n- 引用了「安迅物流」';
    expect(extractPartialJsonStringField(partialJson, 'replyMarkdown')).toBe(
      '第一行分析：\n- 引用了「安迅物流」',
    );

    // A. Pure provenance Q&A -> Tier 1 plain Markdown stream (1 call, skips vault RAG)
    mockStreamText.mockReturnValueOnce(
      makeStreamResult('这段职责主要基于你的**安迅物流**原始经历，强调了异常处理逻辑。'),
    );
    const liveReplies: string[] = [];
    const qaRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '安迅物流这段内容用了哪些依据？为什么这么写？',
      model: STUB_MODEL,
      onEvent: (evt) => {
        if (evt.type === 'delta' && evt.liveReplyMarkdown) {
          liveReplies.push(evt.liveReplyMarkdown);
        }
      },
    });
    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(qaRes.message.executionTier).toBe('tier1_direct_stream');
    expect(qaRes.message.content).toContain('安迅物流');
    expect(liveReplies.length).toBeGreaterThan(0);

    // B. Quoted side-pane micro-edit -> 1 call, returns per-item inlineSuggestions
    mockStreamText.mockClear();
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        items: [
          {
            index: 0,
            after: '站内调度：搭建多车队运力匹配后台并贯通月结对账。',
            diffSummary: '精简并聚焦业务交付结果',
            evidenceUsed: ['母稿对应事实'],
            riskFlags: [],
          },
        ],
      }),
    );
    const quoteRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '帮我精简这句话',
      quotedTarget: {
        lockKey: 'work_experience:fact-work-1-hdr:1',
        sectionType: 'work_experience',
        sectionId: 'work',
        sectionTitle: '工作经历',
        groupLabel: '安迅物流',
        anchorId: 'fact-work-1-hdr',
        itemIndex: 0,
        bulletIndex: 1,
        text: '站内排班：设计多车队运力动态匹配后台并落地月结汇总。',
      },
      model: STUB_MODEL,
    });
    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(quoteRes.message.executionTier).toBe('tier1_direct_stream');
    expect(quoteRes.mutatedResume).toBe(false);
    expect(quoteRes.message.inlineSuggestions).toHaveLength(1);
    expect(quoteRes.message.inlineSuggestions?.[0].after).toContain('月结对账');

    // C. Direct runInlineResumeEdit API helper on multi-bullet project/work group
    mockStreamText.mockClear();
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        items: [
          {
            index: 0,
            after: '重构核销状态机：消除跨零点错账故障。',
            diffSummary: '改成结果前置句式',
            evidenceUsed: ['母稿对应事实'],
            riskFlags: [],
          },
          {
            index: 1,
            after: '上线动态运力匹配：覆盖多车队月结。',
            diffSummary: '动词强化并压缩冗余词',
            evidenceUsed: ['母稿对应事实'],
            riskFlags: [],
          },
        ],
      }),
    );
    const inlineRes = await runInlineResumeEdit({
      userId: TEST_USER_ID,
      draftId: draft.id,
      actionId: 'result_first',
      target: {
        lockKey: 'work_experience:fact-work-1-hdr:all',
        sectionType: 'work_experience',
        sectionId: 'work',
        sectionTitle: '工作经历',
        groupLabel: '安迅物流',
        anchorId: 'fact-work-1-hdr',
        itemIndex: 0,
        text: 'merged',
        bullets: [
          LOCKED_BULLET_TEXT,
          '站内排班：设计多车队运力动态匹配后台并落地月结汇总。',
        ],
      },
      model: STUB_MODEL,
    });
    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(inlineRes.items).toHaveLength(2);
    expect(inlineRes.items[0].bulletIndex).toBe(0);
    expect(inlineRes.items[1].bulletIndex).toBe(1);
  });

  it('3. 单条锁定保护（lockedItems）：深度重构与 Agent 改稿均绝不覆盖锁定条文', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '星海供应链',
      title: '高级供应链系统产品经理',
      jd: '负责大型园区物流调度、TMS 计费引擎及异常挂账处置闭环。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    // Lock bullet #0 of WORK_GROUP + summary
    const lockedSummary = 'LOCKED_SUMMARY：专注物流清结算与智能调度产品研发。';
    await updateDraftAgentPrefs(TEST_USER_ID, draft.id, {
      lockedItems: [
        {
          key: 'summary',
          sectionType: 'summary',
          groupLabel: '个人简介',
          textSnapshot: lockedSummary,
          lockedAt: new Date().toISOString(),
        },
        {
          key: 'work_experience:fact-work-1-hdr:0',
          sectionType: 'work_experience',
          groupLabel: WORK_GROUP,
          anchorId: 'fact-work-1-hdr',
          bulletIndex: 0,
          textSnapshot: LOCKED_BULLET_TEXT,
          lockedAt: new Date().toISOString(),
        },
      ],
    });

    // Model attempts to overwrite BOTH summary and locked work bullet #0 under reconstruct scale
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        strategySummary: ['深度重构'],
        summary: '试图被覆盖的新个人简介',
        skills: ['系统设计：TMS 调度、规则引擎'],
        workExperiences: [
          {
            anchorId: 'fact-work-1-hdr',
            bullets: [
              '试图被篡改覆盖的第0条锁定要点',
              '全新重构的第1条工作要点：搭建自动化派单调度工作台。',
            ],
          },
        ],
        projects: [
          {
            header: '园区智能调度平台｜产品经理｜2024.01–2024.10',
            bullets: ['调度设计：设计车位动态分配与异常告警流。'],
          },
        ],
        metricsToVerify: [],
        provenance: [],
        followUpSuggestions: [],
      }),
    );

    const recomposed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      synthesisScaleId: 'reconstruct',
      model: STUB_MODEL,
    });
    const addedTexts = recomposed.draft.overrides.added?.map((a) => a.text) ?? [];
    expect(addedTexts).toContain(lockedSummary);
    expect(addedTexts).not.toContain('试图被覆盖的新个人简介');
    expect(addedTexts).toContain(LOCKED_BULLET_TEXT);
    expect(addedTexts).not.toContain('试图被篡改覆盖的第0条锁定要点');
    expect(recomposed.draft.overrides.lockedItems).toHaveLength(2);

    // Also test Agent patch_resume attempt to overwrite locked summary & work bullet #0
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '已尝试重写工作经历。',
        patch: {
          summary: 'Agent试图覆盖个人简介',
          workUpdates: [
            {
              targetIndex: 0,
              company: '安迅物流',
              bullets: [
                'Agent试图覆盖第0条锁定要点',
                'Agent更新的第1条非锁定要点：建立运力峰值调度策略。',
              ],
            },
          ],
        },
      }),
    );

    const agentRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '把个人简介和第一段工作经历全部重写一遍',
      model: STUB_MODEL,
    });

    const summarySec = (agentRes.resume.sections as ResumeSection[]).find(
      (s) => s.type === 'summary',
    );
    expect((summarySec?.content as { text?: string })?.text).toBe(lockedSummary);

    const workSec = (agentRes.resume.sections as ResumeSection[]).find(
      (s) => s.type === 'work_experience',
    );
    const workHighlights =
      ((workSec?.content as { items?: Array<{ highlights?: string[] }> })?.items?.[0]
        ?.highlights ?? []);
    expect(workHighlights[0]).toBe(LOCKED_BULLET_TEXT);
    expect(workHighlights[1]).toContain('建立运力峰值调度策略');
    expect(agentRes.message.content).toContain('原样保留');

    const latestDraft = await getDraft(TEST_USER_ID, draft.id);
    expect(latestDraft?.overrides.lockedItems).toHaveLength(2);
  });

  it('4. RAG v2 升级：全库无盲区双路向量召回 + RankLLM 列表重排 + 元数据过滤 + 邻接窗', async () => {
    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: '多智能体协作人工兜底闸门设计',
          sourceGroup: '个人项目素材',
          category: 'AI架构',
          positioning: 'verified_work',
          summary: '通过异常挂账复核队列与人工审批开关保障自动驾驶调度安全。',
          contentSnippet: [
            '# 1. 概述背景',
            '本项目探讨了现代自动化平台的设计演进历程。',
            '# 2. 核心闸门机制与实测成效',
            '采用挂账队列分发与二次复核触发器，拦截 99.4% 的高危误操作并控制在 120ms 内响应。',
          ].join('\n\n'),
          domains: ['AI智能体', '异常治理'],
        },
        {
          title: '餐饮外卖优惠券核销模板',
          sourceGroup: '行业参考',
          category: '营销方案',
          positioning: 'domain_study',
          summary: '零售券包满减规则说明。',
          contentSnippet: '# 1. 满减配置\n支持节假日满 100 减 20 与门店核销券码展示。',
          domains: ['零售营销'],
        },
        {
          title: '供应链计费规则说明（无量化基线）',
          sourceGroup: '个人项目素材',
          category: '业务规则',
          positioning: 'verified_work',
          summary: '整理物流计费节点与审批流转。',
          contentSnippet: '# 1. 计费审批\n梳理承运商账单月结审批流程，优化各角色协作界面。',
          domains: ['供应链'],
        },
      ],
    });

    await ensureVaultRagIndex(TEST_USER_ID);
    const listed = await listReferenceMaterials(TEST_USER_ID, { limit: 20 });
    const matHitl = listed.items.find((m) => m.title.includes('人工兜底'));
    const matRetail = listed.items.find((m) => m.title.includes('餐饮外卖'));
    expect(matHitl).toBeTruthy();
    expect(matRetail).toBeTruthy();

    // A. Pure RankLLM permutation parser checks
    expect(parseRankLlmPermutation('<think>思考</think> [3] > [1] > [3] > [2]', 4)).toEqual([
      2, 0, 1, 3,
    ]);

    // B. Full-vault dual-channel vector recall finds semantic match even with ZERO BM25 keyword overlap!
    const allChunkRows = (await db
      .select()
      .from(careerRagChunks)
      .where(eq(careerRagChunks.userId, TEST_USER_ID))) as Array<typeof careerRagChunks.$inferSelect>;
    const hitlChunkIds = new Set(
      allChunkRows.filter((r) => r.sourceId === matHitl!.id).map((r) => r.id),
    );

    const denseRes = await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: 'Human-In-The-Loop Safety Fallback',
      topK: 4,
      expandNeighbors: true,
      minScoreThreshold: 0,
      embeddingConfig: {
        enabled: true,
        baseURL: 'https://mock-embed.local/v1',
        apiKey: 'mock',
        model: 'test-bge',
        embedFn: async (texts) =>
          texts.map((t, idx) => {
            if (idx === 0) return [1, 0, 0]; // query vector
            return t.includes('复核触发器') || t.includes('人工兜底')
              ? [0.99, 0.01, 0]
              : [0.05, 0.99, 0];
          }),
      },
      rerankerConfig: {
        mode: 'rankllm',
        windowSize: 6,
        completeRankLlmFn: async (prompt) => {
          // Verify RankLLM receives passage numbering `[1] ...` and promotes exact mechanism chunk first
          expect(prompt).toContain('Passages:');
          const matchHitl = /\[(\d+)\][^\n]*99\.4%/.exec(prompt);
          if (matchHitl) {
            return `[${matchHitl[1]}] > [1]`;
          }
          return '[1] > [2]';
        },
      },
    });

    expect(denseRes.stats.retrievalMode).toBe('hybrid_rrf');
    expect(denseRes.stats.rerankMode).toBe('rankllm');
    expect(denseRes.hits.length).toBeGreaterThan(0);
    expect(hitlChunkIds.has(denseRes.hits[0].chunkId)).toBe(true);
    // Small-to-Big neighbor merging included sibling chunk heading/text
    expect(denseRes.hits[0].expandedNeighborCount).toBeGreaterThanOrEqual(1);
    expect(denseRes.hits[0].content).toContain('自动化平台的设计演进');

    // C. Metadata filtering: excludeSourceIds + requireMetrics + domainFilter
    const filteredRes = await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: '异常 规则 审批',
      domainFilter: ['供应链', 'AI智能体'],
      excludeSourceIds: [matRetail!.id],
      requireMetrics: true,
      topK: 6,
    });
    expect(filteredRes.hits.some((h) => h.sourceId === matRetail!.id)).toBe(false);
    expect(filteredRes.hits.every((h) => /\d/.test(h.content))).toBe(true);
    expect(filteredRes.stats.filteredOutCount).toBeGreaterThan(0);

    // D. Sliding window RankLLM directly reorders across multiple windows when > windowSize
    const manyItems = Array.from({ length: 8 }, (_, idx) => ({
      id: `item-${idx}`,
      sourceType: 'reference_material' as const,
      sourceId: `src-${idx}`,
      sourceTitle: `文档 ${idx}`,
      positioning: 'portfolio_case',
      headingPath: `章节 ${idx}`,
      content: idx === 7 ? '黄金靶向核心实测指标 99.9%' : `普通概述文本 ${idx}`,
      baseScore: 10 - idx,
    }));
    const rrRes = await rerankWithRankLlm('核心实测指标', manyItems, {
      mode: 'rankllm',
      windowSize: 4,
      stepSize: 2,
      completeRankLlmFn: async (prompt) => {
        const hitLine = /\[(\d+)\][^\n]*黄金靶向/.exec(prompt);
        return hitLine ? `[${hitLine[1]}] > [1]` : '[1] > [2]';
      },
    });
    expect(rrRes.appliedMode).toBe('rankllm');
    expect(rrRes.ranked[0].id).toBe('item-7');
  });
});
