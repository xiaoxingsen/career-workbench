import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v081-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { careerMasterRevisions } from '@/lib/db/schema-career';
import { buildMasterResumePayload, exportMasterResume, getMasterResumePreview } from './service';
import type { Fact } from './types';

const TEST_USER = 'v081-master-template-user';

const MASTER_FACTS: Fact[] = [
  {
    id: 'f-name',
    section: '基本信息',
    group: '姓名',
    block: '姓名',
    kind: 'field',
    text: '姓名：测试候选人',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '母稿.md', location: '第 1 行' }],
  },
  {
    id: 'f-role',
    section: '基本信息',
    group: '求职意向',
    block: '求职意向',
    kind: 'field',
    text: '求职意向：AI 产品经理',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '母稿.md', location: '第 2 行' }],
  },
  {
    id: 'f-summary',
    section: '个人简介',
    group: '个人简介',
    block: '个人简介',
    kind: 'bullet',
    text: '具备 3 年企业级 SaaS 与 AI 工作台产品落地经验。',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: ['3 年'],
    sources: [{ file: '母稿.md', location: '第 4 行' }],
  },
  {
    id: 'f-work-hdr',
    section: '工作经历',
    group: '星河智能｜AI 产品经理｜2024.01—至今',
    block: '星河智能｜AI 产品经理｜2024.01—至今',
    kind: 'header',
    text: '星河智能｜AI 产品经理｜2024.01—至今',
    tags: [],
    confirmed: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '母稿.md', location: '第 6 行' }],
    entry: { org: '星河智能', title: 'AI 产品经理', start: '2024.01', end: '至今', current: true },
  },
  {
    id: 'f-work-b1',
    section: '工作经历',
    group: '星河智能｜AI 产品经理｜2024.01—至今',
    block: '星河智能｜AI 产品经理｜2024.01—至今',
    kind: 'bullet',
    text: '主导智能工单与规则引擎上线，核对效率提升 45%。',
    tags: ['规则引擎'],
    confirmed: true,
    delivery: 'live',
    numbers: ['45%'],
    sources: [{ file: '母稿.md', location: '第 7 行' }],
  },
  {
    id: 'f-work-archived',
    section: '工作经历',
    group: '星河智能｜AI 产品经理｜2024.01—至今',
    block: '星河智能｜AI 产品经理｜2024.01—至今',
    kind: 'bullet',
    text: '已归档废稿不应进入模板。',
    tags: [],
    confirmed: false,
    archived: true,
    delivery: 'unknown',
    numbers: [],
    sources: [{ file: '母稿.md', location: '第 8 行' }],
  },
  {
    id: 'f-skills',
    section: '专业技能',
    group: '专业技能',
    block: '专业技能',
    kind: 'bullet',
    text: '数据工具：SQL、Python、Figma',
    tags: ['SQL', 'Python'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: '母稿.md', location: '第 10 行' }],
  },
];

beforeAll(async () => {
  await dbReady;
  await db
    .insert(users)
    .values({
      id: TEST_USER,
      name: '模板导出测试用户',
      email: 'v081-test@example.invalid',
      authType: 'local',
    })
    .onConflictDoNothing();
  await db.insert(careerMasterRevisions).values({
    id: crypto.randomUUID(),
    userId: TEST_USER,
    revision: 1,
    facts: MASTER_FACTS,
    conflicts: [],
    note: '测试母稿',
  });
});

afterAll(async () => {
  await adapter.close();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore Windows cleanup race
  }
});

describe('v0.8.1 Master-to-Template & Auto-Reveal Export', () => {
  it('converts master facts into standard template sections while excluding archived items', async () => {
    const payload = buildMasterResumePayload(MASTER_FACTS, { template: 'modern' });
    expect(payload.title).toBe('测试候选人_母简历');
    expect(payload.template).toBe('modern');
    expect(payload.factCount).toBe(6);

    const preview = await getMasterResumePreview(TEST_USER, 'minimal');
    expect(preview.hasMaster).toBe(true);
    expect(preview.template).toBe('minimal');

    const sectionTypes = preview.sections.map((s) => s.type);
    expect(sectionTypes).toContain('personal_info');
    expect(sectionTypes).toContain('summary');
    expect(sectionTypes).toContain('work_experience');
    expect(sectionTypes).toContain('skills');

    const work = preview.sections.find((s) => s.type === 'work_experience');
    const serialized = JSON.stringify(work?.content ?? {});
    expect(serialized).toContain('星河智能');
    expect(serialized).toContain('核对效率提升 45%');
    expect(serialized).not.toContain('已归档废稿不应进入模板');
  });

  it('persists exported master resume files into career-exports/ and returns exact savedPath', async () => {
    const expectedDir = join(dirname(process.env.SQLITE_PATH!), 'career-exports');

    const mdRes = await exportMasterResume(TEST_USER, { format: 'md' });
    expect(mdRes.fileName).toBe('测试候选人_母简历.md');
    expect(mdRes.savedPath.startsWith(expectedDir)).toBe(true);
    expect(existsSync(mdRes.savedPath)).toBe(true);
    expect(readFileSync(mdRes.savedPath)).toEqual(mdRes.bytes);

    const docxRes = await exportMasterResume(TEST_USER, { format: 'docx', template: 'classic' });
    expect(docxRes.fileName).toBe('测试候选人_母简历.docx');
    expect(docxRes.savedPath.startsWith(expectedDir)).toBe(true);
    expect(existsSync(docxRes.savedPath)).toBe(true);
    expect(docxRes.bytes.length).toBeGreaterThan(200);
  });
});
