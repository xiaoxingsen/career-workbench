import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';

const mockGenerateText = vi.hoisted(() => vi.fn());

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
  };
});

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0101-test-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  BUILTIN_SECTION_SCHEMAS,
  composeExperienceHeader,
  formatSectionLocally,
  formatSectionWithAI,
  getSectionSchema,
} from './section-schemas';
import { appendParagraph, appendParagraphs, getMaster } from './service';
import type { Fact } from './types';

const TEST_USER = 'test-user-section-adder-v0101';
const FAKE_MODEL = { modelId: 'mock-model' } as unknown as LanguageModel;

describe('Section Schemas, AI Formatting & Batch Append v0.10.1', () => {
  beforeAll(async () => {
    await dbReady;
    const now = new Date();
    await db
      .insert(users)
      .values({
        id: TEST_USER,
        email: 'test-v0101@example.com',
        name: 'Test V0101',
        authType: 'local',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
  });

  afterAll(() => {
    try {
      adapter.close();
    } catch {
      // ignore
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('1. provides distinct mode schemas for all 10 master sections and custom fallback', () => {
    const expectedSections = [
      '工作经历',
      '实习经历',
      '项目经历',
      '科研经历',
      '教育背景',
      '专业技能',
      '个人简介',
      '荣誉奖项',
      '证书',
      '基本信息',
    ];
    for (const sec of expectedSections) {
      expect(BUILTIN_SECTION_SCHEMAS[sec]).toBeDefined();
      expect(getSectionSchema(sec).section).toBe(sec);
    }
    expect(getSectionSchema('基本信息').mode).toBe('field');
    expect(getSectionSchema('工作经历').mode).toBe('experience');
    expect(getSectionSchema('专业技能').mode).toBe('flat');

    const fallback = getSectionSchema('开源社区贡献');
    expect(fallback.mode).toBe('flat');
    expect(fallback.section).toBe('开源社区贡献');

    expect(
      composeExperienceHeader('工作经历', {
        org: '星河数科',
        role: 'AI产品经理',
        period: '2023.03—2025.08',
      }),
    ).toBe('AI产品经理｜星河数科　2023.03—2025.08');
    expect(
      composeExperienceHeader('项目经历', {
        org: 'RAG问数平台',
        role: '核心负责人',
        period: '2024.10—2025.02',
      }),
    ).toBe('RAG问数平台｜核心负责人　2024.10—2025.02');
  });

  it('2. parses field, experience, and flat sections deterministically via formatSectionLocally', () => {
    const basic = formatSectionLocally(
      '基本信息',
      '姓名：合成候选人甲，电话 13800001234，邮箱 demo@example.com，意向岗位：AI产品经理',
    );
    expect(basic.mode).toBe('field');
    expect(basic.items.some((i) => i.group === '姓名' && i.text.includes('合成候选人甲'))).toBe(true);
    expect(basic.items.some((i) => i.group === '电话' && i.text.includes('13800001234'))).toBe(true);
    expect(basic.items.some((i) => i.group === '邮箱' && i.text.includes('demo@example.com'))).toBe(true);
    expect(basic.items.some((i) => i.group === '求职意向' && i.text.includes('AI产品经理'))).toBe(true);

    const exp = formatSectionLocally(
      '工作经历',
      'AI产品经理｜星河数科　2023.03—2025.08\n- 检索增强：构建 200 条评测集，准确率提升至 88%。\n- 权限治理：完成 RBAC 改造。',
    );
    expect(exp.mode).toBe('experience');
    expect(exp.items.filter((i) => i.kind === 'header').length).toBe(1);
    expect(exp.items.filter((i) => i.kind === 'bullet').length).toBe(2);

    const skills = formatSectionLocally('专业技能', '- AI能力：Agent 工作流、RAG 评测\n- 工具：Figma、SQL');
    expect(skills.mode).toBe('flat');
    expect(skills.items.map((i) => i.text)).toEqual(['AI能力：Agent 工作流、RAG 评测', '工具：Figma、SQL']);
  });

  it('3. formats with AI schema prompts and flags ungrounded numbers via inspectRewriteRisks', async () => {
    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        items: [
          { label: '姓名', value: '合成候选人甲' },
          { label: '邮箱', value: 'demo@example.com' },
        ],
        warnings: [],
      }),
    });

    const aiBasic = await formatSectionWithAI(FAKE_MODEL, {
      section: '基本信息',
      rawText: '我是合成候选人甲，邮箱 demo@example.com',
    });
    expect(aiBasic.usedModel).toBe(true);
    expect(aiBasic.items).toHaveLength(2);
    expect(aiBasic.items[0]).toMatchObject({ kind: 'field', group: '姓名', text: '姓名：合成候选人甲' });

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        header: 'RAG问数工作台｜负责人　2024.10—2025.02',
        bullets: [
          '检索口径护栏：上线字段白名单并将准确率提升至 99%。',
        ],
        warnings: [],
      }),
    });

    const aiProj = await formatSectionWithAI(FAKE_MODEL, {
      section: '项目经历',
      rawText: '2024.10-2025.02 负责RAG问数工作台，设计检索口径护栏，降低幻觉。',
    });
    expect(aiProj.usedModel).toBe(true);
    expect(aiProj.items[0].kind).toBe('header');
    expect(aiProj.items[1].kind).toBe('bullet');
    // 99% did not appear in rawText, so inspectRewriteRisks must flag it!
    expect(aiProj.risks.length).toBeGreaterThan(0);
    expect(aiProj.risks[0].flags.some((f) => f.code.includes('number') || f.label.includes('数字'))).toBe(true);
  });

  it('4. persists batch field + experience items via appendParagraphs and keeps single appendParagraph working', async () => {
    const batchBasic = await appendParagraphs(TEST_USER, {
      baseRevision: 0,
      items: [
        { section: '基本信息', group: '姓名', kind: 'field', text: '姓名：合成候选人甲' },
        { section: '基本信息', group: '电话', kind: 'field', text: '电话：13800001234' },
      ],
    });
    expect(batchBasic.revision).toBe(1);
    expect(batchBasic.factIds).toHaveLength(2);

    const batchProj = await appendParagraphs(TEST_USER, {
      baseRevision: batchBasic.revision,
      items: [
        {
          section: '项目经历',
          kind: 'header',
          text: 'RAG问数工作台｜负责人　2024.10—2025.02',
        },
        {
          section: '项目经历',
          kind: 'bullet',
          text: '检索口径护栏：设计字段白名单与人工复核闸门，降低幻觉率 35%。',
        },
      ],
    });
    expect(batchProj.revision).toBe(2);
    expect(batchProj.factIds).toHaveLength(2);

    const single = await appendParagraph(TEST_USER, {
      baseRevision: batchProj.revision,
      section: '专业技能',
      group: '专业技能',
      kind: 'bullet',
      text: '大模型产品：Prompt 工程、RAG 评测集设计',
    });
    expect(single.revision).toBe(3);

    const master = await getMaster(TEST_USER);
    const facts = (master?.facts as Fact[]) ?? [];
    const projHeader = facts.find((f) => f.section === '项目经历' && f.kind === 'header');
    const projBullet = facts.find((f) => f.section === '项目经历' && f.kind === 'bullet');
    expect(projHeader?.entry?.start).toBe('2024.10');
    expect(projBullet?.group).toBe('RAG问数工作台｜负责人　2024.10—2025.02');
    expect(facts.some((f) => f.section === '基本信息' && f.kind === 'field' && f.group === '电话')).toBe(true);
    expect(facts.some((f) => f.section === '专业技能' && f.kind === 'bullet')).toBe(true);
  });
});
