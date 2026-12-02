import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v061-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { DE_AI_WRITING_RULES, optimizeExperienceGroup, optimizeExperienceText } from './model';
import { buildSections } from './render';
import { exportMasterResume, getMaster, importIntoMaster } from './service';
import { finalizeFacts, linesFromText, structureLines } from './structure';
import type { Fact } from './types';

function mockLanguageModel(reply: string, onPrompt?: (prompt: string) => void): LanguageModel {
  return {
    specificationVersion: 'v3',
    provider: 'mock',
    modelId: 'deepseek-chat',
    supportedUrls: {},
    async doGenerate(options: { prompt?: unknown }) {
      onPrompt?.(JSON.stringify(options.prompt ?? ''));
      return {
        content: [{ type: 'text', text: reply }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error('not used');
    },
  } as unknown as LanguageModel;
}

const TEST_USER_ID = 'test-user-v061';

describe('v0.6.1 master resume parsing improvements', () => {
  it('keeps un-prefixed labelled bullets inside the experience and strips markdown bold & indented wraps', () => {
    const raw = [
      '# **工作经历**',
      '#### 样例物流科技有限公司｜产品经理｜2025.01–2026.03',
      '业务工具交付：主导结算系统与看板需求梳理',
      '  并在团队内推广验证上线。',
      '1. **规则与质量治理**：沉淀字段字典与对账校验规则',
      '• 上线运行：支撑日常复核',
    ].join('\n');

    const lines = linesFromText(raw, 'sample.md');
    const structured = structureLines(lines, 'sample.md');
    const bullets = structured.facts.filter((f) => f.kind === 'bullet');

    expect(structured.facts.filter((f) => f.kind === 'header')).toHaveLength(1);
    expect(bullets).toHaveLength(3);
    expect(bullets[0].text).toBe('业务工具交付：主导结算系统与看板需求梳理并在团队内推广验证上线。');
    expect(bullets[1].text).toBe('规则与质量治理：沉淀字段字典与对账校验规则');
    expect(bullets[2].text).toBe('上线运行：支撑日常复核');
    expect(new Set(bullets.map((b) => b.group)).size).toBe(1);
  });
});

describe('v0.6.1 preview-edited import', () => {
  beforeAll(async () => {
    await dbReady;
    await db
      .insert(users)
      .values({ id: TEST_USER_ID, email: 'v061@example.invalid', name: '测试乙', authType: 'local' })
      .onConflictDoNothing();
  });

  afterAll(() => {
    try {
      adapter.close();
    } catch {
      // ignore close errors on teardown
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('persists user-adjusted preview facts while preserving filename provenance', async () => {
    const editedFacts: Fact[] = finalizeFacts(
      structureLines(
        linesFromText(
          [
            '# 基本信息',
            '姓名：测试乙',
            '# 工作经历',
            '## 样例科技有限公司｜产品经理｜2025.02–2026.04',
            '- 合并后要点：负责需求梳理与规则校验，交付日常核对看板。',
          ].join('\n'),
          'preview-edited.md',
        ),
        'preview-edited.md',
      ).facts,
    );

    const outcome = await importIntoMaster(TEST_USER_ID, {
      name: 'preview-edited.md',
      facts: editedFacts,
      adopt: true,
      provisionalLatest: true,
      context: 'resume',
    });

    expect(outcome.added).toBe(editedFacts.length);
    const saved = await getMaster(TEST_USER_ID);
    const bullets = ((saved?.facts ?? []) as Fact[]).filter((f) => f.kind === 'bullet');
    expect(bullets).toHaveLength(1);
    expect(bullets[0].text).toContain('合并后要点：');
    expect(bullets[0].sources[0]?.file).toBe('preview-edited.md');
    expect(bullets[0].confirmed).toBe(true);
  });

  it('exports full work, project, education, multi-line summary and colon-less skills in docx and md', async () => {
    const richUser = 'test-user-export-v063';
    await db
      .insert(users)
      .values({ id: richUser, email: 'export-v063@example.invalid', name: '导出测试', authType: 'local' })
      .onConflictDoNothing();

    const fullFacts: Fact[] = finalizeFacts(
      structureLines(
        linesFromText(
          [
            '# 基本信息',
            '姓名：导出测试',
            '电话：13800001234',
            '邮箱：export@example.invalid',
            '住址：测试市',
            '# 个人简介',
            '- 简介版本一：AI 产品经历',
            '- 简介版本二：供应链规则建模',
            '# 专业技能',
            '- Python、SQL、Axure',
            '# 工作经历',
            '## 样例科技有限公司｜AI产品经理｜2025.01–2026.06',
            '- 工具落地：主导对账看板上线并投入日常核对。',
            '# 项目经历',
            '## 智能结算项目｜负责人｜2025.06–2026.06',
            '- 规则设计：拆解多档位计费口径。',
            '# 教育背景',
            '## 样例大学｜交通运输 硕士｜2022.09–2025.06',
            '- 奖学金：二等奖学金。',
          ].join('\n'),
          'export-source.md',
        ),
        'export-source.md',
      ).facts,
    );

    await importIntoMaster(richUser, { name: 'export-source.md', facts: fullFacts, adopt: true, context: 'resume' });

    const built = buildSections(
      fullFacts,
      fullFacts.map((f) => ({ factId: f.id, text: f.text, original: f.text, reason: '', requirementIds: [] })),
      'AI产品经理',
    );
    expect(built.map((s) => s.title)).toEqual(['个人信息', '个人简介', '专业技能', '工作经历', '项目经历', '教育背景']);
    const summarySec = built.find((s) => s.type === 'summary');
    expect((summarySec?.content as { text: string }).text).toBe('简介版本一：AI 产品经历\n简介版本二：供应链规则建模');
    const skillsSec = built.find((s) => s.type === 'skills');
    expect((skillsSec?.content as { categories: Array<{ name: string; skills: string[] }> }).categories[0]).toMatchObject({
      name: '核心技能',
      skills: ['Python', 'SQL', 'Axure'],
    });

    const mdExport = await exportMasterResume(richUser, { format: 'md' });
    const mdText = mdExport.bytes.toString('utf8');
    expect(mdText).toContain('# 工作经历');
    expect(mdText).toContain('## 样例科技有限公司｜AI产品经理｜2025.01–2026.06');

    const docxExport = await exportMasterResume(richUser, { format: 'docx', template: 'classic' });
    expect(docxExport.bytes.subarray(0, 2).toString('utf8')).toBe('PK');
    expect(docxExport.bytes.length).toBeGreaterThan(2000);
  });
});

describe('v0.6.1 context-aware & group AI optimization', () => {
  it('injects siblingBullets and customInstruction into single-bullet optimization prompt', async () => {
    let seenPrompt = '';
    const model = mockLanguageModel(
      JSON.stringify({
        text: '规则治理：建立字段字典与逐行回归校验规则，上线后拦截金额与字段错位。',
        reason: '结合同经历其余要点，聚焦规则治理',
      }),
      (p) => {
        seenPrompt = p;
      },
    );

    const out = await optimizeExperienceText(model, {
      text: '规则与质量治理：负责数据口径、规则变更及异常确认。',
      section: '工作经历',
      group: '样例科技｜AI产品经理｜2026.01–2026.09',
      style: 'custom',
      customInstruction: '保留小标题，突出字段字典与回归校验',
      siblingBullets: ['业务工具交付：主导结算系统与人员看板需求设计并上线。'],
    });

    expect(DE_AI_WRITING_RULES).toContain('抓手');
    expect(seenPrompt).toContain('同段经历的其他要点');
    expect(seenPrompt).toContain('业务工具交付：主导结算系统与人员看板需求设计并上线');
    expect(seenPrompt).toContain('用户自定义补充要求：保留小标题，突出字段字典与回归校验');
    expect(out.style).toBe('custom');
    expect(out.suggested).toContain('规则治理：');
  });

  it('optimizes an entire experience holistically and preserves omitted bullets safely', async () => {
    let seenPrompt = '';
    const model = mockLanguageModel(
      JSON.stringify({
        summary: '拆分为工具交付、需求规划与规则校验三条互补职责',
        items: [
          {
            id: 'b1',
            text: '业务工具交付：主导结算系统与人员看板设计并上线，将重复核对转为可复用流程。',
            reason: '去冗余并保留上线交付结论',
          },
          {
            id: 'b2',
            text: '需求规划：从 3 类台账梳理 283 条记录，推动 2 个核心场景完成原型与验收。',
            reason: '精简并保留真实数字口径',
          },
        ],
      }),
      (p) => {
        seenPrompt = p;
      },
    );

    const out = await optimizeExperienceGroup(model, {
      section: '工作经历',
      group: '样例科技｜产品经理｜2026.01–2026.09',
      style: 'result',
      bullets: [
        { id: 'b1', text: '业务工具交付：主导结算系统与人员看板的需求梳理、规则设计并已投入运行。' },
        { id: 'b2', text: '部门需求规划：结合 3 类工作台账梳理 283 条记录，重点推动 2 个场景并输出原型。' },
        { id: 'b3', text: '规则治理：负责口径确认并沉淀字段字典。' },
      ],
    });

    expect(seenPrompt).toContain('待协同优化的要点列表');
    expect(out.summary).toBe('拆分为工具交付、需求规划与规则校验三条互补职责');
    expect(out.items).toHaveLength(3);
    expect(out.items[0].changed).toBe(true);
    expect(out.items[1].changed).toBe(true);
    expect(out.items[1].riskFlags).toHaveLength(0);
    expect(out.items[2].changed).toBe(false);
    expect(out.items[2].suggested).toBe('规则治理：负责口径确认并沉淀字段字典。');
  });
});
