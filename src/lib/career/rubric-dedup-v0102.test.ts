import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0102-test-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerMasterRevisions, careerPromptPacks } from '@/lib/db/schema-career';
import { detectCrossSectionDuplicates } from './duplicate-check';
import { importDiscoveredJobs } from './discovery';
import { runAiSemanticReview } from './matching/evaluator';
import { listTargetDirections } from './materials';
import { BUILTIN_DIRECTION_PRESETS, getDirectionEvidenceGuide } from './materials-types';
import {
  BUILTIN_PROMPT_PACKS,
  EVIDENCE_ATTRIBUTION_RULES,
  matchTrackDictionaries,
} from './optimizer/pm-rubric';
import {
  assembleInvestigateSelectPrompt,
  assembleRewritePrompt,
  listPromptPacks,
  toEffectivePromptPack,
} from './optimizer/prompts';
import type { Fact, Pick, Requirement } from './types';

const TEST_USER = 'test-user-rubric-dedup-v0102';
const LEGACY_USER = 'test-user-legacy-5packs-v0102';

const SAMPLE_FACTS: Fact[] = [
  {
    id: 'w-1',
    section: '工作经历',
    group: '星河速运｜运营转产品｜2024.01—2025.08',
    block: '星河速运｜运营转产品｜2024.01—2025.08',
    kind: 'bullet',
    text: '排查供应商考核结算对账差异，梳理按站点每日核对规则，将原来每季耗时数天的集中对账改为各站每日核对。',
    tags: ['结算', '对账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 1 行' }],
  },
  {
    id: 'p-1',
    section: '项目经历',
    group: '供应商结算对账平台｜产品负责人｜2024.03—2024.12',
    block: '供应商结算对账平台｜产品负责人｜2024.03—2024.12',
    kind: 'bullet',
    text: '梳理供应商考核结算对账差异，设计按站点每日核对规则，将每季耗时数天的集中对账改为各站每日核对。',
    tags: ['结算', '对账'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 5 行' }],
  },
  {
    id: 'p-2',
    section: '项目经历',
    group: '仓储机械臂 PoC｜方案设计｜2025.01—2025.05',
    block: '仓储机械臂 PoC｜方案设计｜2025.01—2025.05',
    kind: 'bullet',
    text: '围绕混箱码垛与拆垛场景设计仿真评估边界，完成三维数字孪生原型并推进内部试点演示。',
    tags: ['具身智能', '数字孪生'],
    confirmed: true,
    delivery: 'prototype',
    numbers: [],
    sources: [{ file: '合成母稿.md', location: '第 9 行' }],
  },
];

describe('PM Research Quality Upgrades v0.10.2', () => {
  let discoveredJobId = '';

  beforeAll(async () => {
    await dbReady;
    const now = new Date();
    await db
      .insert(users)
      .values([
        {
          id: TEST_USER,
          email: 'v0102-test@example.com',
          name: 'Test V0102',
          authType: 'local',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: LEGACY_USER,
          email: 'v0102-legacy@example.com',
          name: 'Legacy V0102',
          authType: 'local',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .onConflictDoNothing();

    // Seed LEGACY_USER with only the first 5 builtin prompt packs (including a user edit on pack 1)
    for (const preset of BUILTIN_PROMPT_PACKS.slice(0, 5)) {
      await db.insert(careerPromptPacks).values({
        id: `legacy-${preset.key}`,
        userId: LEGACY_USER,
        key: preset.key,
        name: preset.key === 'pm_general_real' ? '我微调过的默认包' : preset.name,
        description: preset.description,
        builtin: true,
        directionKey: preset.directionKey,
        stages: preset.stages,
        writingGuard: preset.writingGuard,
        options: preset.options,
        isDefault: preset.isDefault,
        sortOrder: preset.sortOrder,
        createdAt: now,
        updatedAt: now,
      });
    }

    await db.insert(careerMasterRevisions).values({
      id: 'rev-v0102-1',
      userId: TEST_USER,
      revision: 1,
      facts: SAMPLE_FACTS,
      conflicts: [],
      sourceFiles: ['合成母稿.md'],
      createdAt: now,
    });

    const imported = await importDiscoveredJobs(TEST_USER, {
      format: 'json',
      platform: 'boss',
      json: [
        {
          externalId: 'boss-v0102-b2b',
          company: '顺达供应链',
          title: 'B端结算与对账产品经理',
          salary: '25-35K',
          city: '深圳',
          jd: '负责OMS/BMS供应商结算与跨组织对账规则引擎设计，优化异常单据与月结效率。',
        },
      ],
    });
    discoveredJobId = imported.items[0].id;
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

  it('1. incrementally seeds 6th builtin prompt pack (pm_ops_transition) without overwriting user edits', async () => {
    const packs = await listPromptPacks(LEGACY_USER);
    expect(packs).toHaveLength(6);
    expect(packs.some((p) => p.key === 'pm_ops_transition' && p.builtin)).toBe(true);
    const customized = packs.find((p) => p.key === 'pm_general_real');
    expect(customized?.name).toBe('我微调过的默认包');
    expect(customized?.isDefault).toBe(true);
  });

  it('2. embeds attribution/denominator rules & clarify chains into prompts', async () => {
    expect(EVIDENCE_ATTRIBUTION_RULES.length).toBeGreaterThanOrEqual(6);
    const tracks = matchTrackDictionaries('负责WMS仓储对账与供应商结算口径设计');
    expect(tracks.length).toBeGreaterThan(0);
    expect(tracks[0].clarifyChain).toContain('结算对账');
    expect(tracks[0].attributionBoundary).toContain('不硬算节省比例');

    const packs = await listPromptPacks(TEST_USER);
    const opsPack = toEffectivePromptPack(packs.find((p) => p.key === 'pm_ops_transition')!);

    const rewritePrompt = assembleRewritePrompt({
      pack: opsPack,
      targetFact: SAMPLE_FACTS[0],
      siblingBullets: [],
      jobLabel: '顺达供应链 · B端结算产品经理',
      jdText: '负责供应商考核结算与对账系统建设',
    });
    expect(rewritePrompt).toContain('口径与归因边界');
    expect(rewritePrompt).toContain('不硬算节省比例');

    const req: Requirement = {
      id: 'req-1',
      text: '设计供应商结算对账规则与异常兜底流程',
      kind: '职责',
      concepts: ['结算', '对账'],
    };
    const investigatePrompt = assembleInvestigateSelectPrompt({
      pack: opsPack,
      requirement: req,
      personalCandidates: [
        {
          factId: SAMPLE_FACTS[0].id,
          section: SAMPLE_FACTS[0].section,
          group: SAMPLE_FACTS[0].group,
          text: SAMPLE_FACTS[0].text,
          delivery: SAMPLE_FACTS[0].delivery,
          inDraft: true,
          matchedBy: 'direct_concept',
          matchReasons: ['概念命中：结算'],
          score: 90,
        },
      ],
      materialCandidates: [],
      clarifications: [],
      jobLabel: '顺达供应链 · B端结算产品经理',
      directionKey: 'b2b_pm',
    });
    expect(investigatePrompt).toContain('追问顺序');
    expect(investigatePrompt).toContain('口径红线');
  });

  it('3. exposes direction evidence guides on target directions and discovery semantic review', async () => {
    for (const preset of BUILTIN_DIRECTION_PRESETS) {
      expect(getDirectionEvidenceGuide(preset.key).length).toBeGreaterThan(15);
    }

    const dirs = await listTargetDirections(TEST_USER);
    const b2bDir = dirs.find((d) => d.key === 'b2b_pm');
    expect(b2bDir?.evidenceGuide).toContain('节点');

    const reviewRes = await runAiSemanticReview(TEST_USER, discoveredJobId);
    expect(reviewRes.review.suggestedAngle).toContain('赛道证据重点');
  });

  it('4. detects overlapping 工作经历 vs 项目经历 bullets while ignoring distinct experiences', () => {
    const picks: Pick[] = SAMPLE_FACTS.map((f) => ({
      factId: f.id,
      text: f.text,
      original: f.text,
      requirementIds: ['req-1'],
      reason: 'test',
    }));

    const duplicates = detectCrossSectionDuplicates(picks, SAMPLE_FACTS);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0].workFactId).toBe('w-1');
    expect(duplicates[0].projectFactId).toBe('p-1');
    expect(duplicates[0].sharedSignals.length).toBeGreaterThan(0);
  });
});
