import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0200-test-${process.pid}-${Date.now()}`);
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
import {
  createNewThreadInSession,
  deleteThreadInSession,
  normalizeAgentSessionThreads,
  renameThreadInSession,
  switchThreadInSession,
} from './optimizer/agent-threads';
import { runResumeAgentTurn } from './optimizer/resume-agent';
import {
  checkModelVisionSupport,
  isVisionUnsupportedError,
  sanitizeImageAttachments,
} from './optimizer/vision-support';
import { createJob, generateDraft, getDraft, updateDraftAgentThreads } from './service';
import type { Fact, ResumeAgentSession } from './types';

const TEST_USER_ID = 'test-user-v0200';
const VISION_MODEL = {
  specificationVersion: 'v1',
  provider: 'openai',
  modelId: 'gpt-4o',
} as unknown as LanguageModel;

const WORK_GROUP = '智算云｜AI产品经理｜2024.02–至今';
const EDU_GROUP = '华南理工大学｜计算机科学与技术 本科｜2018.09–2022.06';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-work-h',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'header',
    text: WORK_GROUP,
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-work-b',
    section: '工作经历',
    group: WORK_GROUP,
    block: WORK_GROUP,
    kind: 'bullet',
    text: 'Agent 编排平台：负责多轮问答与工具路由，提升复杂任务完成率。',
    tags: ['Agent'],
    confirmed: true,
    delivery: 'live',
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
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L3' }],
  },
];

// Minimal 1x1 transparent PNG data URL
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeStreamResult(payload: unknown) {
  const text = JSON.stringify(payload);
  return {
    fullStream: (async function* () {
      yield { type: 'text-delta', id: 't0', text };
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 900, outputTokens: 200 },
      };
    })(),
    totalUsage: Promise.resolve({ inputTokens: 900, outputTokens: 200 }),
  };
}

describe('v0.20.0: Multimodal Vision Agent & Multi-Conversation Thread Sidebar', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'v0200 tester',
        email: 'v0200@example.com',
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
      note: 'init v0200',
    });
  });

  afterAll(async () => {
    await (adapter as unknown as { close?: () => Promise<void> }).close?.();
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup lock
    }
  });

  it('detects model vision capabilities accurately and sanitizes multimodal image attachments', () => {
    expect(checkModelVisionSupport({ model: 'gpt-4o' }).supported).toBe(true);
    expect(checkModelVisionSupport({ model: 'claude-sonnet-4-20250514' }).supported).toBe(true);
    expect(checkModelVisionSupport({ model: 'gemini-2.5-flash' }).supported).toBe(true);
    expect(checkModelVisionSupport({ model: 'qwen2.5vl:7b' }).supported).toBe(true);
    expect(checkModelVisionSupport({ model: 'deepseek-chat' }).supported).toBe(false);
    expect(checkModelVisionSupport({ model: 'qwen2.5:14b' }).supported).toBe(false);
    expect(
      checkModelVisionSupport({ model: 'my-custom-local-vlm', customSupportsVision: true }).supported,
    ).toBe(true);
    expect(
      checkModelVisionSupport({ model: 'gpt-4o', customSupportsVision: false }).supported,
    ).toBe(false);

    expect(
      isVisionUnsupportedError(new Error('400 Bad Request: unknown variant `image_url`, expected text')),
    ).toBe(true);

    const sanitized = sanitizeImageAttachments([
      { id: '1', name: 'jd.png', mimeType: 'image/png', dataUrl: TINY_PNG_DATA_URL },
      { id: '2', name: 'bad.svg', mimeType: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,AAAA' },
      { id: '3', name: 'http', mimeType: 'image/png', dataUrl: 'https://example.com/a.png' },
    ]);
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0]?.name).toBe('jd.png');
  });

  it('migrates legacy sessions and handles thread create/switch/rename/delete cleanly', () => {
    const legacySession: ResumeAgentSession = {
      synthesisScaleId: 'graft',
      pinnedMaterialIds: [],
      messages: [
        { id: 'm1', role: 'user', content: '为什么这样写第一段？', createdAt: '2026-12-09T01:00:00Z' },
        { id: 'm2', role: 'assistant', content: '因为参考了你的 Agent 经历。', createdAt: '2026-12-09T01:00:05Z' },
      ],
      snapshots: [],
      updatedAt: '2026-12-09T01:00:05Z',
    };

    const norm = normalizeAgentSessionThreads(legacySession);
    expect(norm.threads).toHaveLength(1);
    expect(norm.activeThreadId).toBe('thread-main');
    expect(norm.activeThread?.title).toContain('为什么这样写第一段');

    const created = createNewThreadInSession(legacySession, '排查项目二');
    expect(created.session.threads).toHaveLength(2);
    expect(created.session.activeThreadId).toBe(created.thread.id);
    expect(created.session.messages).toHaveLength(0);

    const renamed = renameThreadInSession(created.session, created.thread.id, 'JD对照讨论');
    expect(renamed.threads?.find((t) => t.id === created.thread.id)?.title).toBe('JD对照讨论');

    const switchedBack = switchThreadInSession(renamed, 'thread-main');
    expect(switchedBack.activeThreadId).toBe('thread-main');
    expect(switchedBack.messages).toHaveLength(2);

    const deleted = deleteThreadInSession(switchedBack, created.thread.id);
    expect(deleted.threads).toHaveLength(1);
  });

  it('passes multimodal image parts to streamText and keeps multi-conversation threads isolated per draft', async () => {
    const job = await createJob(TEST_USER_ID, {
      company: '测试AI公司',
      title: '高级AI产品经理',
      jd: '负责多模态 Agent 产品设计',
    });
    const { draft } = await generateDraft(TEST_USER_ID, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    mockStreamText.mockImplementationOnce((callArgs: Record<string, unknown>) => {
      // Verify multimodal messages payload was constructed properly
      const messages = callArgs.messages as Array<{
        role: string;
        content: Array<{ type: string; image?: Buffer; text?: string }>;
      }>;
      expect(Array.isArray(messages)).toBe(true);
      expect(messages[0]?.content.some((part) => part.type === 'image' && Buffer.isBuffer(part.image))).toBe(
        true,
      );
      return makeStreamResult({
        action: 'respond_only',
        replyMarkdown: '已识别你上传的岗位截图，建议强化多模态评测指标。',
      });
    });

    const turn1 = await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      userMessage: '帮我看下这张 JD 截图里的核心考察点',
      attachments: [
        {
          id: 'img-1',
          name: 'jd-shot.png',
          mimeType: 'image/png',
          dataUrl: TINY_PNG_DATA_URL,
        },
      ],
      model: VISION_MODEL,
      modelMeta: { provider: 'openai', modelId: 'gpt-4o' },
    });

    expect(turn1.mutatedResume).toBe(false);
    const firstThreadId = turn1.draft.overrides.agentSession?.activeThreadId;
    expect(firstThreadId).toBeTruthy();
    expect(turn1.draft.overrides.agentSession?.messages[0]?.attachments).toHaveLength(1);

    // Create a second independent thread on the same draft
    const withThread2 = await updateDraftAgentThreads(TEST_USER_ID, draft.id, {
      type: 'create',
      title: '独立追问二',
    });
    const secondThreadId = withThread2.overrides.agentSession?.activeThreadId;
    expect(secondThreadId).toBeTruthy();
    expect(secondThreadId).not.toBe(firstThreadId);
    expect(withThread2.overrides.agentSession?.messages).toHaveLength(0);

    // Send message in thread 2 (should keep thread 1 untouched)
    mockStreamText.mockImplementationOnce((callArgs: Record<string, unknown>) => {
      expect(typeof callArgs.prompt).toBe('string');
      return makeStreamResult({
        action: 'respond_only',
        replyMarkdown: '这是独立对话二里的回答。',
      });
    });

    await runResumeAgentTurn({
      userId: TEST_USER_ID,
      draftId: draft.id,
      threadId: secondThreadId,
      userMessage: '在第二个对话里单独问一下个人简介怎么改？',
      model: VISION_MODEL,
      modelMeta: { provider: 'openai', modelId: 'gpt-4o' },
    });

    const switchedBack = await updateDraftAgentThreads(TEST_USER_ID, draft.id, {
      type: 'switch',
      threadId: firstThreadId!,
    });
    expect(switchedBack.overrides.agentSession?.threads).toHaveLength(2);
    expect(switchedBack.overrides.agentSession?.messages).toHaveLength(2);
    expect(switchedBack.overrides.agentSession?.messages[0]?.attachments?.[0]?.name).toBe('jd-shot.png');

    // Verify upstream vision-unsupported error produces clear guidance
    mockStreamText.mockImplementationOnce(() => {
      throw new Error('400 Bad Request: model does not support image input (image_url)');
    });

    await expect(
      runResumeAgentTurn({
        userId: TEST_USER_ID,
        draftId: draft.id,
        userMessage: '看下这张图',
        attachments: [
          {
            id: 'img-2',
            name: 'shot.png',
            mimeType: 'image/png',
            dataUrl: TINY_PNG_DATA_URL,
          },
        ],
        model: VISION_MODEL,
        modelMeta: { provider: 'openai', modelId: 'some-text-model' },
      }),
    ).rejects.toThrow(/不支持图片多模态输入/);

    const latest = await getDraft(TEST_USER_ID, draft.id);
    expect(latest?.overrides.agentSession?.threads).toHaveLength(2);
  });
});
