import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0180-test-${process.pid}-${Date.now()}`);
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
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { importReferenceMaterials } from './materials';
import { classifyUserIntent } from './optimizer/agent-intent';
import {
  BUILTIN_AGENT_SKILLS,
  listAllAgentSkills,
  resolveEnabledAgentSkills,
} from './optimizer/agent-skills';
import {
  assembleManagedAgentContext,
  compactConversationHistory,
  extractWorkingMemoryConstraints,
} from './optimizer/context-manager';
import { composeTailoredResumeForDraft } from './optimizer/holistic-composer';
import { runResumeAgentTurn } from './optimizer/resume-agent';
import {
  ensureVaultRagIndex,
  expandRagDocumentNeighbors,
  getVaultRagStats,
  retrieveVaultRagChunks,
} from './optimizer/vault-rag';
import type { ResumeSection } from './render';
import { createJob, generateDraft } from './service';
import type { AgentSkillDefinition, Fact, ResumeAgentMessage } from './types';

const TEST_USER_ID = 'test-user-v0180';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'deepseek',
  modelId: 'deepseek-chat',
} as unknown as LanguageModel;

const WORK_GROUP = '汇通金科｜资深产品经理｜2023.04–至今';
const EDU_GROUP = '上海财经大学｜金融信息工程 本科｜2018.09–2022.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '姓名：陈序',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-edu-1',
    section: '教育背景',
    group: EDU_GROUP,
    block: EDU_GROUP,
    kind: 'header',
    text: EDU_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-summary-1',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '5 年 B 端交易清分与资金对账中台产品经验，熟悉跨渠道清分规则与异常挂账闭环。',
    tags: ['清分结算', '资金对账'],
    confirmed: true,
    delivery: 'live',
    numbers: ['5'],
    sources: [{ file: 'master.md', location: 'L3' }],
  },
  {
    id: 'fact-skills-1',
    section: '专业技能',
    group: '专业技能',
    block: '专业技能',
    kind: 'bullet',
    text: '清分对账产品｜差错挂账状态机｜SQL 对账核查｜Agent 工作流编排',
    tags: ['清分', 'SQL'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L4' }],
  },
  {
    id: 'fact-work-h1',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'header',
    text: WORK_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L5' }],
  },
  {
    id: 'fact-work-b1',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: '资金清分规则：负责多渠道清分账期配置与异常挂账自动重跑方案设计。',
    tags: ['清分', '挂账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
  {
    id: 'fact-proj-1-h',
    section: '项目经历',
    group: '旧版人工对账台｜产品经理｜2023.06–2023.12',
    block: '旧版人工对账台｜产品经理｜2023.06–2023.12',
    kind: 'header',
    text: '旧版人工对账台｜产品经理｜2023.06–2023.12',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L7' }],
  },
  {
    id: 'fact-proj-1-b',
    section: '项目经历',
    group: '旧版人工对账台｜产品经理｜2023.06–2023.12',
    block: '旧版人工对账台｜产品经理｜2023.06–2023.12',
    kind: 'bullet',
    text: '人工核对：汇总每日银行回单并由运营导出表格手工勾兑。',
    tags: ['对账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L8' }],
  },
];

function makeStreamResult(payload: unknown, reasoning = '已结合 RAG 切片核对上下文。') {
  const jsonText = JSON.stringify(payload);
  return {
    fullStream: (async function* () {
      yield { type: 'reasoning-delta', id: 'r0', text: reasoning };
      yield { type: 'text-delta', id: 't0', text: jsonText.slice(0, 80) };
      yield { type: 'text-delta', id: 't0', text: jsonText.slice(80) };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 1600, outputTokens: 360 },
      };
    })(),
    totalUsage: Promise.resolve({ inputTokens: 1600, outputTokens: 360 }),
  };
}

describe('v0.18.0: Personal Vault Hybrid RAG, 3-way Auto Intent, 4-Layer Context & Agent Skills', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0180 tester',
        email: 'v0180@example.com',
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
      note: 'init v0180 test',
    });

    const longClearingDoc = [
      '# 1. 清分日切与多渠道账期口径设计',
      '针对银联、网联与第三方直连通道的差异化 T+1 日切时点，抽象统一账期批次键（channel_code + clear_batch_no），解决跨零点交易归属错位导致的假长短款问题。'.repeat(
        3,
      ),
      '# 2. 差异挂账状态机与自动核销闭环',
      '构建待核查、自动重试中、通道补单、人工挂账及核销完结 5 态流转规则，将重复调单工单与通道回执号关联，异常单据自动重跑并沉淀审计轨迹。'.repeat(
        3,
      ),
      '# 3. T+0 预清分与资金备付金水位预警',
      '接入实时头寸流水对核心大商户备付金进行动态测算，当通道延迟超过 SLA 阈值时触发多级告警并冻结自动划拨。'.repeat(
        3,
      ),
    ].join('\n\n');

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: '跨渠道清分结算核心架构方案',
          sourceGroup: '个人项目素材',
          category: '方案设计',
          positioning: 'portfolio_case',
          summary: '多渠道统一账期批号、差异挂账 5 态流转状态机与自动重跑核销架构。',
          contentSnippet: longClearingDoc,
          domains: ['清分结算', '资金对账', '状态机'],
        },
        {
          title: '风控拒付异常拦截复盘',
          sourceGroup: '个人项目素材',
          category: '复盘',
          positioning: 'portfolio_case',
          summary: '针对拒付与调单场景建立多维度规则拦截与凭证自动化打包模块。',
          contentSnippet: '将发卡行拒付原因码映射为 14 类标准举证模板，提升复核流转效率。',
          domains: ['风控', '拒付'],
        },
        {
          title: '支付清分行业监管口径白皮书',
          sourceGroup: '行业参考',
          category: '行业研究',
          positioning: 'domain_study',
          summary: '梳理备付金集中存管、二清合规边界与反洗钱大额报送节点。',
          contentSnippet: '要求分账指令与资金划拨指令分离校验，不得滞留未清分资金超过法定周期。',
          domains: ['支付合规', '备付金'],
        },
      ],
    });
  });

  afterAll(async () => {
    await (adapter as unknown as { close?: () => Promise<void> }).close?.();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Vault Hybrid RAG 支持增量 content_hash 索引、零配置 BM25 + 多样性截断、可选 RRF 向量融合及邻居切片展开', async () => {
    const firstSync = await ensureVaultRagIndex(TEST_USER_ID);
    expect(firstSync.totalSources).toBeGreaterThanOrEqual(6); // 工作/项目/简介/技能 + 3篇参考资料
    expect(firstSync.totalChunks).toBeGreaterThanOrEqual(7);
    expect(firstSync.indexedNew).toBe(firstSync.totalChunks);

    // 二次同步应全部命中 content_hash 缓存跳过写入
    const secondSync = await ensureVaultRagIndex(TEST_USER_ID);
    expect(secondSync.indexedNew).toBe(0);
    expect(secondSync.deletedOld).toBe(0);

    // 零配置 BM25 检索 + 单来源最多返回 1 段，确保结果覆盖多个相关来源
    const bm25Res = await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: '跨渠道清分账期与差异挂账状态机设计',
      topK: 4,
      maxChunksPerSource: 1,
    });
    expect(bm25Res.stats.retrievalMode).toBe('bm25');
    expect(bm25Res.hits.length).toBeGreaterThanOrEqual(2);
    expect(bm25Res.hits[0].sourceTitle).toContain('清分');
    const uniqueSources = new Set(bm25Res.hits.map((h) => h.sourceId));
    expect(uniqueSources.size).toBe(bm25Res.hits.length);

    // 邻居切片展开：对多切片长文档展开连续块
    const clearingHit = bm25Res.hits.find((h) => h.sourceTitle === '跨渠道清分结算核心架构方案');
    expect(clearingHit).toBeDefined();
    const neighbors = await expandRagDocumentNeighbors({
      userId: TEST_USER_ID,
      sourceId: clearingHit!.sourceId,
      limit: 6,
    });
    expect(neighbors.length).toBeGreaterThanOrEqual(2);
    expect(neighbors.some((n) => n.content.includes('T+1'))).toBe(true);
    expect(neighbors.some((n) => n.content.includes('备付金'))).toBe(true);

    // 开启可选 Dense Embedding + RRF 融合，验证向量写入 SQLite 并可复用缓存
    const embedFn = vi.fn(async (texts: string[]) =>
      texts.map((t) => (t.includes('状态机') || t.includes('清分') ? [0.95, 0.1, 0.05] : [0.05, 0.9, 0.05])),
    );
    const hybridRes = await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: '清分状态机',
      topK: 4,
      embeddingConfig: {
        enabled: true,
        baseURL: 'https://api.siliconflow.cn/v1',
        apiKey: 'stub-key',
        model: 'BAAI/bge-m3',
        embedFn,
      },
    });
    expect(hybridRes.stats.retrievalMode).toBe('hybrid_rrf');
    expect(embedFn).toHaveBeenCalledTimes(1);

    const statsAfterEmbed = await getVaultRagStats(TEST_USER_ID);
    expect(statsAfterEmbed.embeddedChunks).toBeGreaterThan(0);

    // 第二次向量检索时 shortlist 中已缓存的切片只需为 query 调用 1 次 embedding（Batch length === 1）
    await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: '清分账期',
      topK: 4,
      embeddingConfig: {
        enabled: true,
        baseURL: 'https://api.siliconflow.cn/v1',
        apiKey: 'stub-key',
        model: 'BAAI/bge-m3',
        embedFn,
      },
    });
    expect(embedFn.mock.calls[1][0]).toHaveLength(1);
  });

  it('2. 自动三路意图识别闭环：纯追问禁改稿 -> 模棱批评先给按钮不改稿 -> 回复"改吧"精准只改目标项目保留手工简介', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '汇付清分云',
      title: '清分结算高级产品经理',
      jd: '负责多渠道清分日切账期规则、差异挂账状态机与备付金水位核查中台落地。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });
    const initComposed = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });

    // 模拟用户在右侧手动编辑了「个人简介」，用于检验局部改稿绝不覆盖用户手改文本
    const liveBefore = await resumeRepository.findById(initComposed.draft.resumeId);
    const sumSecBefore = liveBefore!.sections.find((sec: { type: string }) => sec.type === 'summary');
    expect(sumSecBefore).toBeDefined();
    await resumeRepository.updateSection(sumSecBefore!.id, {
      content: { text: '【手工微调保留】专注清分对账与 B 端账务系统从 0 到 1 搭建。' },
    });

    // Turn 1: 纯追问溯源 — 即使 mock 模型误返 patch_resume，也必须被 never_mutate 物理拦截
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '第一段项目主要参考了《跨渠道清分结算核心架构方案》与底稿工作经历。',
        patch: {
          summary: '被误覆盖的简介',
        },
        followUpSuggestions: ['建议追问挂账状态机细节'],
      }),
    );

    const turn1 = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '刚才第一段项目用了哪些参考资料？',
      model: STUB_MODEL,
    });
    expect(turn1.message.detectedIntent?.policy).toBe('never_mutate');
    expect(turn1.mutatedResume).toBe(false);
    expect(turn1.message.content).toContain('跨渠道清分结算');
    const summaryAfterTurn1 = (turn1.resume.sections as ResumeSection[]).find((s) => s.type === 'summary');
    expect((summaryAfterTurn1?.content as { text?: string })?.text).toContain('【手工微调保留】');

    // Turn 2: 模棱两可批评/探讨 — 进入 propose_with_confirm_button，不直接改右侧简历但附带一键执行按钮
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '第一段项目目前偏重人工表格汇总，建议直接重构为「跨渠道清分与差异挂账状态机」方案。',
        proposedAction: {
          label: '✨ 按此方案重构第1段项目',
          promptToExecute: '按此方案把第1段项目经历替换为跨渠道清分与差异挂账 5 态流转项目，保留个人简介不动',
        },
        patch: {
          summary: '不应提前修改的简介',
        },
        followUpSuggestions: ['确认就按此改写'],
      }),
    );

    const turn2 = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '第一段项目是不是有点水，能不能加点清分结算架构细节？',
      model: STUB_MODEL,
    });
    expect(turn2.message.detectedIntent?.policy).toBe('propose_with_confirm_button');
    expect(turn2.mutatedResume).toBe(false);
    expect(turn2.message.proposedAction).toBeDefined();
    expect(turn2.message.proposedAction?.targetScopes).toContain('projects');
    const summaryAfterTurn2 = (turn2.resume.sections as ResumeSection[]).find((s) => s.type === 'summary');
    expect((summaryAfterTurn2?.content as { text?: string })?.text).toContain('【手工微调保留】');

    // Turn 3: 简短口头确认 "改吧" -> 继承上一条 proposedAction 自动转 direct_mutate，只改 projects
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '已按刚才方案把第1段项目升级为「跨渠道清分与差异挂账状态机重构」，并完整保留你的个人简介。',
        snapshotLabel: '重构第1段清分项目',
        patch: {
          summary: '即便模型多传了 summary 也应被 allowedScopes 锁拦截',
          projectUpdates: {
            mode: 'replace_index',
            targetIndex: 0,
            items: [
              {
                header: '跨渠道清分与差异挂账状态机重构｜产品负责人｜2024.01–2024.09',
                bullets: [
                  '统一账期日切口径：抽象 channel_code + clear_batch_no 联合账期键，消除跨零点长短款错位。',
                  '五态挂账自动核销：建立待核查/自动重试/通道补单/人工挂账/完结状态机，串联通道回执自动重跑。',
                ],
                provenance: {
                  masterBasis: '汇通金科在职清分规则与对账台底座',
                  materialIds: [],
                  borrowedSummary: '融入跨渠道清分结算架构方案的账期切分与挂账状态机细节',
                  rationale: '精准对齐 JD 清分日切与挂账状态机要求',
                },
              },
            ],
          },
        },
      }),
    );

    const turn3 = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '改吧',
      model: STUB_MODEL,
    });
    expect(turn3.message.detectedIntent?.policy).toBe('direct_mutate');
    expect(turn3.mutatedResume).toBe(true);
    expect(turn3.message.changedScopes).toEqual(['项目经历 #1']);

    const projectAfterTurn3 = (turn3.resume.sections as ResumeSection[]).find((s) => s.type === 'projects');
    const projectItems = ((projectAfterTurn3?.content as { items?: Array<{ name?: string; description?: string }> })?.items ?? []);
    expect(projectItems[0]?.name).toContain('跨渠道清分与差异挂账状态机重构');

    // 验证用户手工改过的个人简介与硬锚点公司、学校仍完整保留
    const summaryAfterTurn3 = (turn3.resume.sections as ResumeSection[]).find((s) => s.type === 'summary');
    expect((summaryAfterTurn3?.content as { text?: string })?.text).toContain('【手工微调保留】');
    expect(turn3.draft.previewText).toContain('汇通金科');
    expect(turn3.draft.previewText).toContain('上海财经大学');
  });

  it('3. 4层上下文管理器：提取常驻工作记忆约束、超过6轮自动压缩早期摘要、局部作用域裁剪未修改板块', () => {
    const messages: ResumeAgentMessage[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `m-${idx}`,
      role: idx % 2 === 0 ? 'user' : 'assistant',
      content:
        idx === 0
          ? '帮我尽量压到1页，说话去AI味接地气一点，不要写早期表单字段，重点突出清分对账闭环！'
          : `第 ${idx + 1} 轮沟通内容：持续打磨第 ${idx} 段表述。`,
      createdAt: new Date(Date.now() + idx * 1000).toISOString(),
      mutatedResume: idx === 3,
      changedScopes: idx === 3 ? ['项目经历'] : undefined,
    }));

    const memory = extractWorkingMemoryConstraints(messages);
    expect(memory.some((m) => m.includes('1 页'))).toBe(true);
    expect(memory.some((m) => m.includes('去 AI 味'))).toBe(true);
    expect(memory.some((m) => m.includes('早期表单字段'))).toBe(true);
    expect(memory.some((m) => m.includes('清分对账闭环'))).toBe(true);

    const compacted = compactConversationHistory(messages, '', 0);
    expect(compacted.summarizedMessageCount).toBe(4);
    expect(compacted.rollingSummary).toContain('用户曾提出');
    expect(compacted.rollingSummary).toContain('Agent 已改稿（项目经历）');
    expect(compacted.recentMessagesText).toContain('第 10 轮沟通内容');
    expect(compacted.recentMessagesText).not.toContain('第 2 轮沟通内容');

    const intent = classifyUserIntent({
      userMessage: '只把第一个项目改成清分状态机方案，保留个人简介和工作经历',
      activeSkills: BUILTIN_AGENT_SKILLS,
    });
    expect(intent.policy).toBe('direct_mutate');
    expect(intent.targetScopes).toEqual(['projects']);
    expect(intent.targetIndex).toBe(0);

    const sampleSections: ResumeSection[] = [
      { type: 'personal_info', title: '基本信息', visible: true, content: { fullName: '陈序', jobTitle: '清分产品经理' } },
      { type: 'summary', title: '个人简介', visible: true, content: { text: '已手改简介' } },
      {
        type: 'work_experience',
        title: '工作经历',
        visible: true,
        content: { items: [{ company: '汇通金科', position: '产品经理', highlights: ['清分规则梳理'] }] },
      },
      {
        type: 'projects',
        title: '项目经历',
        visible: true,
        content: {
          items: [
            { name: '项目A｜负责人｜2024.01–至今', highlights: ['原要点1'] },
            { name: '项目B｜成员｜2023.01–2023.12', highlights: ['原要点2'] },
          ],
        },
      },
    ];

    const managed = assembleManagedAgentContext({
      sections: sampleSections,
      intent,
      provenance: [],
      selectedMaterials: [],
      ragHits: [
        {
          chunkId: 'c1',
          sourceType: 'reference_material',
          sourceId: 'm1',
          sourceTitle: '跨渠道清分架构',
          positioning: 'portfolio_case',
          headingPath: '1. 状态机',
          content: '五态挂账核销',
          score: 12.5,
          retrievalMode: 'bm25',
        },
      ],
      messages,
    });

    expect(managed.formattedContext).toContain('【第 1 层 · 常驻工作记忆与用户约束】');
    expect(managed.formattedContext).toContain('【第 4 层（早期对话压缩摘要）】');
    expect(managed.formattedContext).toContain('本轮未指定修改个人简介，保持保留');
    expect(managed.formattedContext).toContain('本轮无需修改，保持原文保留');
    expect(managed.formattedContext).toContain('【第 3 层 · 个人资料库 RAG 召回的高相关语义切片（共 1 段）】');
  });

  it('4. 插件化 Agent Skill 系统：7 个内置预设 + 用户自定义扩展 + 只读 Skill 防改稿物理锁', async () => {
    expect(BUILTIN_AGENT_SKILLS).toHaveLength(7);

    const customSkill: AgentSkillDefinition = {
      id: 'custom-clearing-audit',
      slash: '/clearing-audit',
      name: '清分合规审计改写',
      shortLabel: '清分审计',
      icon: '🧾',
      description: '从人行备付金二清合规视角重塑清分结算项目经历。',
      builtin: false,
      enabled: true,
      executionPolicy: 'mutate_allowed',
      targetScopes: ['projects'],
      triggerKeywords: ['二清合规', '清分审计'],
      ragQueryBoost: '备付金 存管 分账指令',
      systemPrompt: '【已激活自定义技能：🧾 清分合规审计改写】请在项目亮点中加入分账指令与资金划拨分离校验描述。',
    };

    const merged = listAllAgentSkills([customSkill], ['one-page-compact']);
    expect(merged.some((s) => s.id === 'custom-clearing-audit' && s.enabled)).toBe(true);
    expect(merged.find((s) => s.id === 'one-page-compact')?.enabled).toBe(false);
    expect(resolveEnabledAgentSkills([customSkill], ['one-page-compact'])).toHaveLength(7);

    const job = await createJob(TEST_USER_ID, {
      company: '通联清算',
      title: '清分产品专家',
      jd: '负责备付金合规清分及通道异常处置平台设计。',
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

    // A. 内置只读 Skill (/interview-prep) 即使模型返回 patch_resume 也绝不改稿
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '针对可能被深挖的清分挂账问题，建议按“日切批次校验 + 五态流转幂等”作答。',
        patch: { summary: '禁止写入的面试改稿' },
      }),
    );

    const prepRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '/interview-prep 这些清分设计如果面试官深挖怎么回答？',
      skillId: 'interview-defense',
      model: STUB_MODEL,
    });
    expect(prepRes.message.detectedIntent?.matchedSkillId).toBe('interview-defense');
    expect(prepRes.message.detectedIntent?.policy).toBe('never_mutate');
    expect(prepRes.mutatedResume).toBe(false);

    // B. 自定义 Skill (/clearing-audit) 被正确识别并注入系统 Prompt
    mockStreamText.mockReturnValueOnce(
      makeStreamResult({
        action: 'patch_resume',
        replyMarkdown: '已按清分合规审计技能补充了分账与划拨分离校验细节。',
        patch: {
          projectUpdates: {
            mode: 'replace_index',
            targetIndex: 0,
            items: [
              {
                header: '备付金合规清分与分账核销平台｜产品负责人｜2024.02–2024.10',
                bullets: [
                  '分账划拨分离校验：遵循备付金监管口径，对分账指令与资金划拨指令实行双签分离核验。',
                ],
                provenance: {
                  masterBasis: '汇通金科清分规则底座',
                  materialIds: [],
                  borrowedSummary: '融入支付清分行业监管口径白皮书的备付金校验规则',
                  rationale: '响应 /clearing-audit 自定义技能要求',
                },
              },
            ],
          },
        },
      }),
    );

    const customRes = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '/clearing-audit 请按二清合规视角强化第一段项目',
      customSkills: [customSkill],
      model: STUB_MODEL,
    });
    expect(customRes.message.detectedIntent?.matchedSkillId).toBe('custom-clearing-audit');
    expect(customRes.message.detectedIntent?.policy).toBe('direct_mutate');
    expect(customRes.mutatedResume).toBe(true);
    const promptPassedToModel = String(
      (mockStreamText.mock.calls[1]?.[0] as { prompt?: string } | undefined)?.prompt ?? '',
    );
    expect(promptPassedToModel).toContain('【已激活自定义技能：🧾 清分合规审计改写】');
  });
});
