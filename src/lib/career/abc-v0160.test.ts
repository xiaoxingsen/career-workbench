import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0160-test-${process.pid}-${Date.now()}`);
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
import { careerMasterRevisions, careerReferenceMaterials } from '@/lib/db/schema-career';
import {
  batchMutateDiscoveredJobs,
  getDiscoverySettings,
  importDiscoveredJobs,
  listDiscoveredJobs,
} from './discovery';
import {
  importReferenceMaterials,
  listReferenceMaterials,
  updateReferenceMaterial,
  uploadDocumentMaterials,
} from './materials';
import { parsePptxText, parseXlsxText } from './office-extract';
import { findMetricPlaceholders } from './optimizer/pm-rubric';
import { composeTailoredResumeForDraft } from './optimizer/holistic-composer';
import {
  buildTelemetrySnapshot,
  extractUsageMetrics,
  recalculateTelemetryCost,
  resolveModelPricing,
} from './optimizer/telemetry';
import {
  createJob,
  generateDraft,
  getMaster,
  promoteDraftSectionToMaster,
} from './service';
import type { Fact } from './types';
import { classifyVaultFile } from './vault-classify';

const TEST_USER_ID = 'test-user-v0160';
const STUB_MODEL = {
  specificationVersion: 'v1',
  provider: 'mock',
  modelId: 'mock-model',
} as unknown as LanguageModel;

const WORK_GROUP = '星河智联｜产品经理｜2023.07–至今';
const EDU_GROUP = '华东理工大学｜工业工程 本科｜2018.09–2022.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-basic-name',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '姓名：林远',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-basic-email',
    section: '基本信息',
    group: '基本信息',
    block: '基本信息',
    kind: 'field',
    text: '邮箱：linyuan@example.com',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
  {
    id: 'fact-edu-h',
    section: '教育背景',
    group: EDU_GROUP,
    block: EDU_GROUP,
    kind: 'header',
    text: EDU_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L3' }],
  },
  {
    id: 'fact-summary',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '3年B端产品与流程中台经验，熟悉需求拆解与跨部门协同落地。',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L4' }],
  },
  {
    id: 'fact-skill-1',
    section: '专业技能',
    group: '专业技能',
    block: '专业技能',
    kind: 'bullet',
    text: '产品工具：SQL、Axure、Figma、PRD 撰写',
    tags: ['SQL'],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L5' }],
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
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L6' }],
  },
  {
    id: 'fact-work-b1',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: '调度策略：负责园区充电与设备派单规则梳理及后台配置页面设计。',
    tags: ['调度', '策略'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L7' }],
  },
  {
    id: 'fact-proj-old-h',
    section: '项目经历',
    group: '早期静态表单优化｜产品助理｜2022.07–2023.02',
    block: '早期静态表单优化｜产品助理｜2022.07–2023.02',
    kind: 'header',
    text: '早期静态表单优化｜产品助理｜2022.07–2023.02',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L8' }],
  },
  {
    id: 'fact-proj-old-b',
    section: '项目经历',
    group: '早期静态表单优化｜产品助理｜2022.07–2023.02',
    block: '早期静态表单优化｜产品助理｜2022.07–2023.02',
    kind: 'bullet',
    text: '表单调整：整理旧版后台录入字段并合并重复提交项。',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L9' }],
  },
];

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a minimal stored (compression=0) ZIP buffer for testing OpenXML parsers offline. */
function buildStoredZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const dataBuf = Buffer.from(file.content, 'utf8');
    const sum = crc32(dataBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

describe('v0.16.0 A-B-C workflow: office upload, vault classifier, holistic composer & master promote', () => {
  let matIds: string[] = [];

  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0160 tester',
        email: 'v0160@example.com',
        authType: 'local',
      })
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    mockGenerateText.mockReset();
    await db.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, TEST_USER_ID));
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0160 test',
    });

    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: '智能调度算法分流复盘',
          sourceGroup: '个人项目素材',
          category: '复盘',
          summary: '重构高并发场站排班与桩位匹配规则，异常拦截与熔断方案。',
          contentSnippet: '将多约束调度拆分为硬规则过滤与动态打分两阶段。',
          domains: ['调度策略', 'B端中台'],
        },
        {
          title: '异常工单与告警中心PRD',
          sourceGroup: '个人项目素材',
          category: 'PRD',
          summary: '梳理12类异常工单触发条件、降级路由与人工复核工作台。',
          contentSnippet: '减少人工巡检重复派单，统一超时升级路径。',
          domains: ['工单中台'],
        },
        {
          title: 'Agent 知识库评测与问答设计',
          sourceGroup: '个人项目素材',
          category: '方案',
          summary: '搭建内部运维知识库 RAG 检索链路与人工抽检标准。',
          contentSnippet: '覆盖长尾排障问答与意图路由阈值调节。',
          domains: ['Agent', 'RAG'],
        },
        {
          title: '计费清分对账规则重构说明',
          sourceGroup: '个人项目素材',
          category: '方案',
          summary: '梳理分时电价、服务费拆分与异常账单拦截口径。',
          domains: ['清分对账'],
        },
        {
          title: '多端运维协同小程序方案',
          sourceGroup: '个人项目素材',
          category: 'PRD',
          summary: '打通现场工单拍照验收与云端派单状态回写。',
          domains: ['移动端'],
        },
        {
          title: '头部企业智能运维对标调研',
          sourceGroup: '行业参考',
          category: '竞品调研',
          summary: '分析行业标杆的调度架构与告警聚合指标口径。',
          domains: ['行业调研'],
        },
        {
          title: 'AI 产品经理高频追问手册',
          sourceGroup: '行业参考',
          category: '学习资料',
          summary: '梳理大模型评测维度与坏例分析标准口径。',
          domains: ['AI评测'],
        },
      ],
    });
    const pool = await listReferenceMaterials(TEST_USER_ID, { limit: 50 });
    matIds = [];
    for (const item of pool.items) {
      matIds.push(item.id);
      const isStudy = item.title.includes('调研') || item.title.includes('手册');
      await updateReferenceMaterial(TEST_USER_ID, item.id, {
        positioning: isStudy ? 'domain_study' : 'verified_work',
      });
    }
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

  it('1. classifyVaultFile 准确区分简历底稿、亲历项目素材与行业参考资料', () => {
    expect(classifyVaultFile('林远_产品经理简历_2026.pdf')).toBe('master_resume');
    expect(
      classifyVaultFile(
        '个人履历备份.txt',
        '教育背景：某大学\n工作经历：某公司\n专业技能：SQL\n项目经历：某项目',
      ),
    ).toBe('master_resume');
    expect(classifyVaultFile('新能源充换电行业竞品调研报告.pptx')).toBe('domain_study');
    expect(classifyVaultFile('AI产品经理面试问答手册.md')).toBe('domain_study');
    expect(classifyVaultFile('智能调度中台重构复盘.docx')).toBe('verified_work');
    expect(classifyVaultFile('异常工单分类明细.xlsx')).toBe('verified_work');
  });

  it('2. parsePptxText / parseXlsxText 与 uploadDocumentMaterials 支持 PPTX / XLSX 入库', async () => {
    const pptxBuf = buildStoredZip([
      {
        name: 'ppt/slides/slide1.xml',
        content:
          '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>智能调度引擎方案总览</a:t></a:r></a:p><a:p><a:r><a:t>双阶段规则过滤与动态配额</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      },
      {
        name: 'ppt/notesSlides/notesSlide1.xml',
        content:
          '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>汇报重点说明高峰时段降级策略</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
      },
    ]);
    const pptxParsed = parsePptxText(pptxBuf);
    expect(pptxParsed.slideCount).toBe(1);
    expect(pptxParsed.text).toContain('智能调度引擎方案总览');
    expect(pptxParsed.text).toContain('演讲备注：汇报重点说明高峰时段降级策略');

    const xlsxBuf = buildStoredZip([
      {
        name: 'xl/workbook.xml',
        content:
          '<workbook><sheets><sheet name="调度指标口径" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: 'xl/sharedStrings.xml',
        content:
          '<sst><si><t>指标项</t></si><si><t>定义说明</t></si><si><t>派单超时率</t></si><si><t>超过15分钟未响应占比</t></si></sst>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row></sheetData></worksheet>',
      },
    ]);
    const xlsxParsed = parseXlsxText(xlsxBuf);
    expect(xlsxParsed.sheetCount).toBe(1);
    expect(xlsxParsed.text).toContain('## Sheet: 调度指标口径');
    expect(xlsxParsed.text).toContain('派单超时率');

    const uploaded = await uploadDocumentMaterials(TEST_USER_ID, [
      { filename: '调度系统汇报.pptx', bytes: pptxBuf, positioning: 'verified_work' },
      { filename: '调度指标表.xlsx', bytes: xlsxBuf, positioning: 'verified_work' },
    ]);
    expect(uploaded.imported).toBe(2);
    expect(uploaded.items.map((i) => i.title)).toEqual(
      expect.arrayContaining(['调度系统汇报', '调度指标表']),
    );
  });

  it('3. composeTailoredResumeForDraft 支持本地初排与两阶段 AI 整份重构、硬锚点锁死及母稿隔离', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '未来能源科技',
      title: 'AI 调度产品经理',
      jd: '负责智能调度策略、异常工单自动化路由与内部知识库 Agent 产品落地；要求熟悉规则引擎与跨团队交付。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    // Local fallback when no model configured
    const localOut = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: draft.id,
      allowLocalFallback: true,
    });
    expect(localOut.holisticPlan.usedModel).toBe(false);
    expect(localOut.draft.previewText).toContain('星河智联');
    expect(localOut.draft.previewText).toContain('华东理工大学');

    // Streaming AI composition (streamText fullStream with reasoning-delta, raw cache-hit usage, text-delta & finish)
    const composedPayloadJson = JSON.stringify({
      strategySummary: [
        '放大智能调度与异常工单中台实战，弱化早期静态表单调整经历',
        '保留在职硬锚点，融合 3 份亲历素材重塑核心项目经历',
      ],
      summary: '聚焦智能调度策略与异常工单自动化中台，具备从规则拆解到知识库 Agent 落地的全链路产品经验。',
      skills: [
        '调度与策略设计：双阶段规则引擎、异常熔断路由、指标口径拆解',
        'AI 与产品工程：RAG 检索编排、评测抽检标准、SQL 数据分析',
      ],
      workExperiences: [
        {
          anchorId: 'fact-work-h1',
          bullets: [
            '调度架构重构：主导园区派单与异常路由规则重构，建立分级告警与超时兜底机制。',
            '协同交付闭环：联合算法与运维团队对齐核心口径，推动高频工单自动化分派上线。',
          ],
        },
      ],
      projects: [
        {
          header: '智能调度与异常工单中台重构｜项目负责人｜2024.03–2024.11',
          bullets: [
            '调度引擎改造：拆分硬规则过滤与动态打分两阶段策略，保障高峰期派单稳定性。',
            '异常路由与知识库赋能：结合 12 类异常工况与内部 Agent 排障检索，人工复核耗时降低 28%[建议核填：28%]。',
          ],
        },
      ],
      metricsToVerify: [
        {
          section: '项目经历',
          label: '智能调度与异常工单中台重构',
          metricText: '28%',
          context: '人工复核耗时降幅为参考估算，请结合实际统计报表确认',
          sourceType: 'ai_suggested',
        },
      ],
    });

    mockStreamText.mockReturnValueOnce({
      fullStream: (async function* () {
        yield { type: 'reasoning-delta', id: 'r0', text: '先锁定星河智联与华东理工锚点，再融合调度与知识库两份素材。' };
        yield {
          type: 'text-delta',
          id: 't0',
          text: composedPayloadJson.slice(0, 120),
        };
        yield {
          type: 'text-delta',
          id: 't0',
          text: composedPayloadJson.slice(120),
        };
        yield {
          type: 'raw',
          rawValue: {
            usage: {
              prompt_tokens: 3000,
              completion_tokens: 900,
              prompt_cache_hit_tokens: 2000,
              completion_tokens_details: { reasoning_tokens: 200 },
            },
          },
        };
        yield {
          type: 'finish',
          finishReason: 'stop',
          totalUsage: {
            inputTokens: 3000,
            outputTokens: 900,
            inputTokenDetails: { cacheReadTokens: 2000, noCacheTokens: 1000 },
            outputTokenDetails: { reasoningTokens: 200, textTokens: 700 },
          },
        };
      })(),
    });

    const progressEvents: string[] = [];
    const aiOut = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: localOut.draft.id,
      model: STUB_MODEL,
      modelMeta: { provider: 'deepseek', modelId: 'deepseek-reasoner' },
      expectedRevision: localOut.draft.revision,
      onProgress: (evt) => {
        progressEvents.push(evt.type);
      },
    });

    expect(aiOut.holisticPlan.usedModel).toBe(true);
    expect(aiOut.holisticPlan.selectedMaterials.length).toBeGreaterThanOrEqual(3);
    expect(aiOut.holisticPlan.metricsToVerify.length).toBeGreaterThanOrEqual(1);
    expect(aiOut.holisticPlan.thinkingSummary).toContain('先锁定星河智联与华东理工锚点');
    expect(aiOut.holisticPlan.telemetry?.inputTokens).toBe(3000);
    expect(aiOut.holisticPlan.telemetry?.outputTokens).toBe(900);
    expect(aiOut.holisticPlan.telemetry?.reasoningTokens).toBe(200);
    expect(aiOut.holisticPlan.telemetry?.cacheHitTokens).toBe(2000);
    expect(aiOut.holisticPlan.telemetry?.estimatedCostCny).toBeCloseTo(
      (1000 * 4.0 + 2000 * 1.0 + 900 * 16.0) / 1_000_000,
      5,
    );
    expect(progressEvents).toContain('stage');
    expect(progressEvents).toContain('materials');
    expect(progressEvents).toContain('delta');
    expect(findMetricPlaceholders(aiOut.draft.previewText)).toEqual([]);
    expect(aiOut.draft.previewText).not.toContain('[建议核填');
    // Locked anchors preserved
    expect(aiOut.draft.previewText).toContain('星河智联');
    expect(aiOut.draft.previewText).toContain('华东理工大学');
    // Reconstructed cross-material project present & weak old project omitted
    expect(aiOut.draft.previewText).toContain('智能调度与异常工单中台重构');
    expect(aiOut.draft.previewText).not.toContain('早期静态表单优化');

    // One-sentence rework replaces holistic overrides cleanly with customInstruction
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        strategySummary: ['按用户指令压缩篇幅至一页重点突出调度成果'],
        summary: '专注智能调度与高并发B端中台落地。',
        skills: ['核心能力：调度策略、异常路由、SQL'],
        workExperiences: [
          {
            anchorId: 'fact-work-h1',
            bullets: ['派单规则重构：主导调度与告警策略上线。'],
          },
        ],
        projects: [
          {
            header: '智能调度与异常工单中台重构｜项目负责人｜2024.03–2024.11',
            bullets: ['核心突破：完成双阶段规则过滤与超时兜底上线。'],
          },
        ],
        metricsToVerify: [],
      }),
    });

    const reworked = await composeTailoredResumeForDraft({
      userId: TEST_USER_ID,
      draftId: aiOut.draft.id,
      model: STUB_MODEL,
      materialIds: [matIds[0], matIds[1]],
      customInstruction: '整体精简压缩，突出双阶段调度成果',
      expectedRevision: aiOut.draft.revision,
    });

    expect(reworked.holisticPlan.customInstruction).toBe('整体精简压缩，突出双阶段调度成果');
    expect(reworked.draft.previewText).toContain('完成双阶段规则过滤与超时兜底上线');

    // Master A-library stays 100% unpolluted (still revision 1 and original project only)
    const masterBeforePromote = await getMaster(TEST_USER_ID);
    expect(masterBeforePromote?.revision).toBe(1);
    expect(masterBeforePromote?.facts.some((f: Fact) => f.text.includes('智能调度与异常工单中台重构'))).toBe(
      false,
    );
  });

  it('4. promoteDraftSectionToMaster 可将 C 区定制满意的新项目按需反哺收入 A 库底稿', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '未来能源科技',
      title: '调度产品经理',
      jd: '负责智能调度与异常路由中台建设。',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    const promoted = await promoteDraftSectionToMaster(TEST_USER_ID, draft.id, {
      section: '项目经历',
      header: '智能调度中台重构｜项目负责人｜2024.03–2024.11',
      targetGroup: '智能调度中台重构｜项目负责人｜2024.03–2024.11',
      bullets: [
        '规则与评分分层：将调度策略拆分为硬规则过滤与动态评分，保障高峰期稳定性。',
        '异常闭环：梳理 12 类异常工况并配置自动熔断路由。',
      ],
    });

    expect(promoted.masterRevision).toBe(2);
    expect(promoted.addedCount).toBe(3);

    const updatedMaster = await getMaster(TEST_USER_ID);
    expect(updatedMaster?.revision).toBe(2);
    expect(
      updatedMaster?.facts.some((f: Fact) => f.text.includes('将调度策略拆分为硬规则过滤与动态评分')),
    ).toBe(true);
  });

  it('5. batchMutateDiscoveredJobs 支持批量修改状态、拉黑公司以及按勾选/作用域批量删除', async () => {
    const imported = await importDiscoveredJobs(TEST_USER_ID, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: 'b-1',
          company: '示例科技甲',
          title: 'AI 产品经理',
          salary: '25-35K',
          city: '上海',
          jd: '负责大模型调度策略与工作台设计落地，协同算法完成业务闭环。',
        },
        {
          externalId: 'b-2',
          company: '示例外包乙',
          title: '中台产品经理',
          salary: '20-30K',
          city: '北京',
          jd: '负责多端协同业务中台建设与审批规则引擎改造。',
        },
        {
          externalId: 'b-3',
          company: '示例科技丙',
          title: '产品助理',
          salary: '12-18K',
          city: '深圳',
          jd: '短',
        },
      ],
    });
    expect(imported.items).toHaveLength(3);
    const id1 = imported.items.find((i) => i.externalId === 'b-1')!.id;
    const id2 = imported.items.find((i) => i.externalId === 'b-2')!.id;

    // 批量收藏 & 批量忽略
    const starred = await batchMutateDiscoveredJobs(TEST_USER_ID, {
      action: 'set_status',
      ids: [id1],
      status: 'shortlisted',
    });
    expect(starred.affected).toBe(1);

    // 批量拉黑公司（不删岗位，设为已忽略并加入公司黑名单）
    const blacklisted = await batchMutateDiscoveredJobs(TEST_USER_ID, {
      action: 'blacklist_companies',
      ids: [id2],
      removeJobs: false,
    });
    expect(blacklisted.affected).toBe(1);
    expect(blacklisted.blacklistedCompanies).toContain('示例外包乙');
    const settings = await getDiscoverySettings(TEST_USER_ID);
    expect(settings.companyBlacklist).toContain('示例外包乙');

    // 按作用域清理「已忽略」与「无JD空壳」
    const delIgnored = await batchMutateDiscoveredJobs(TEST_USER_ID, {
      action: 'delete',
      scope: 'ignored',
    });
    expect(delIgnored.affected).toBe(1);

    const delEmpty = await batchMutateDiscoveredJobs(TEST_USER_ID, {
      action: 'delete',
      scope: 'empty_jd',
    });
    expect(delEmpty.affected).toBe(1);

    const remaining = await listDiscoveredJobs(TEST_USER_ID);
    expect(remaining.items).toHaveLength(1);
    expect(remaining.items[0].id).toBe(id1);
    expect(remaining.items[0].status).toBe('shortlisted');
  });

  it('6. telemetry 模块支持内置模型定价匹配、缓存命中折扣、自定义单价覆盖与用量提取', () => {
    const dsChatRate = resolveModelPricing({ modelId: 'deepseek-chat' });
    expect(dsChatRate.inputPer1MCny).toBe(2.0);
    expect(dsChatRate.cacheHitInputPer1MCny).toBe(0.5);
    expect(dsChatRate.outputPer1MCny).toBe(8.0);

    const localRate = resolveModelPricing({
      modelId: 'qwen2.5:14b',
      baseURL: 'http://127.0.0.1:11434/v1',
    });
    expect(localRate.inputPer1MCny).toBe(0);
    expect(localRate.outputPer1MCny).toBe(0);

    const rawMetrics = extractUsageMetrics(undefined, {
      prompt_tokens: 5000,
      completion_tokens: 1000,
      prompt_cache_hit_tokens: 4000,
      completion_tokens_details: { reasoning_tokens: 300 },
    });
    expect(rawMetrics).toEqual({
      inputTokens: 5000,
      outputTokens: 1000,
      cacheHitTokens: 4000,
      reasoningTokens: 300,
    });

    const snap = buildTelemetrySnapshot({
      provider: 'deepseek',
      modelId: 'deepseek-chat',
      rawUsage: {
        prompt_tokens: 5000,
        completion_tokens: 1000,
        prompt_cache_hit_tokens: 4000,
      },
      durationMs: 20_000,
      ttftMs: 1_200,
    });
    expect(snap.isExactUsage).toBe(true);
    expect(snap.cacheHitRate).toBe(0.8);
    expect(snap.tokensPerSecond).toBe(50);
    // (1000 * 2.0 + 4000 * 0.5 + 1000 * 8.0) / 1_000_000 = 0.012
    expect(snap.estimatedCostCny).toBeCloseTo(0.012, 6);

    const overridden = recalculateTelemetryCost(snap, {
      inputPer1MCny: 10,
      cacheHitInputPer1MCny: 2,
      outputPer1MCny: 30,
    });
    expect(overridden.pricingLabel).toBe('自定义单价');
    // (1000 * 10 + 4000 * 2 + 1000 * 30) / 1_000_000 = 0.048
    expect(overridden.estimatedCostCny).toBeCloseTo(0.048, 6);
  });
});
