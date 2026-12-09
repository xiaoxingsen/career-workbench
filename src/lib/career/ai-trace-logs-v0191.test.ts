import { mkdirSync, rmSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path');
  const dir = path.join(os.tmpdir(), `career-v0191-test-${process.pid}-${Date.now()}`);
  process.env.SQLITE_PATH = path.join(dir, 'test.db');
  return dir;
});

const TEST_USER_ID = 'local-user';

vi.mock('@/lib/career/http', () => ({
  requireUser: vi.fn(async () => TEST_USER_ID),
  unauthorized: vi.fn(() => Response.json({ error: 'Unauthorized' }, { status: 401 })),
  failure: vi.fn((err: unknown) =>
    Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 }),
  ),
}));

import { eq } from 'drizzle-orm';
import { adapter, db, dbReady } from '@/lib/db';
import { users } from '@/lib/db/schema';
import {
  careerMasterRevisions,
  careerRagChunks,
  careerReferenceMaterials,
} from '@/lib/db/schema-career';
import { DELETE as deleteAiLogs, GET as getAiLogs } from '@/app/api/career/ai-logs/route';
import { importReferenceMaterials } from './materials';
import {
  clearAiTraceLogs,
  formatAiTraceLogsAsText,
  listAiTraceLogs,
  recordAiTrace,
  sanitizeTraceUrl,
} from './optimizer/ai-trace-log';
import { retrieveVaultRagChunks } from './optimizer/vault-rag';
import type { Fact } from './types';

const MASTER_FACTS: Fact[] = [
  {
    id: 'fact-work-h',
    section: '工作经历',
    group: '智算物流｜AI 产品经理｜2024.01–至今',
    block: '智算物流｜AI 产品经理｜2024.01–至今',
    kind: 'header',
    text: '智算物流｜AI 产品经理｜2024.01–至今',
    tags: [],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L1' }],
  },
  {
    id: 'fact-work-b',
    section: '工作经历',
    group: '智算物流｜AI 产品经理｜2024.01–至今',
    block: '智算物流｜AI 产品经理｜2024.01–至今',
    kind: 'bullet',
    text: 'RAG 知识库问答：构建物流运维知识库检索链路，提升多跳问答准确度。',
    tags: ['RAG'],
    confirmed: true,
    delivery: 'live',
    numbers: [],
    sources: [{ file: 'master.md', location: 'L2' }],
  },
];

describe('v0.19.1: AI/RAG/Embedding Trace Logs & Diagnostic Endpoint', () => {
  beforeAll(async () => {
    mkdirSync(tempDir, { recursive: true });
    await dbReady;
    await db
      .insert(users)
      .values({
        id: TEST_USER_ID,
        name: 'Local Desktop User',
        email: 'local@desktop.app',
        authType: 'local',
      })
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    clearAiTraceLogs();
    await db.delete(careerRagChunks).where(eq(careerRagChunks.userId, TEST_USER_ID));
    await db.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, TEST_USER_ID));
    await db.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, TEST_USER_ID));
    await db.insert(careerMasterRevisions).values({
      userId: TEST_USER_ID,
      revision: 1,
      facts: MASTER_FACTS,
      conflicts: [],
      note: 'init v0191',
    });
    await importReferenceMaterials(TEST_USER_ID, {
      items: [
        {
          title: 'Ollama 本地向量 RAG 调优笔记',
          sourceGroup: '个人项目素材',
          category: '知识文档',
          positioning: 'portfolio_case',
          summary: '使用 bge-m3 进行本地语义检索与 RRF 融合。',
          contentSnippet: '使用 bge-m3 进行本地语义检索，结合 BM25 与 RRF 提升资料召回效果。',
          domains: ['RAG', 'Ollama'],
        },
      ],
    });
  });

  afterAll(async () => {
    clearAiTraceLogs();
    await (adapter as unknown as { close?: () => Promise<void> }).close?.();
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup lock
    }
  });

  it('sanitizes secrets in URL/detail, keeps ring buffer capped at 300, and supports filtering/text format', () => {
    expect(sanitizeTraceUrl('https://generativelanguage.googleapis.com/v1beta?key=secret123&foo=bar')).toBe(
      'https://generativelanguage.googleapis.com/v1beta?key=***&foo=bar',
    );

    for (let i = 0; i < 310; i += 1) {
      recordAiTrace({
        category: i % 2 === 0 ? 'llm' : 'embedding',
        event: `evt.${i}`,
        status: i === 309 ? 'error' : 'ok',
        model: 'qwen2.5:14b',
        baseURL: 'http://localhost:11434/v1?token=mysecret',
        durationMs: 120,
        summary: `trace-${i}`,
        detail: {
          apiKey: 'sk-should-be-masked',
          endpoint: 'https://api.example.com/v1?api_key=abc',
          count: i,
        },
      });
    }

    const all = listAiTraceLogs({ limit: 300, order: 'asc' });
    expect(all.totalBuffered).toBe(300);
    expect(all.entries[0]?.event).toBe('evt.10');
    const latest = listAiTraceLogs({ limit: 1 });
    expect(latest.entries[0]?.baseURL).toBe('http://localhost:11434/v1?token=***');
    expect(latest.entries[0]?.detail?.apiKey).toBe('***');
    expect(latest.entries[0]?.detail?.endpoint).toBe('https://api.example.com/v1?api_key=***');

    const errorOnly = listAiTraceLogs({ categories: ['embedding'], status: 'error' });
    expect(errorOnly.entries.length).toBe(1);
    expect(errorOnly.entries[0]?.event).toBe('evt.309');

    const txt = formatAiTraceLogsAsText(errorOnly.entries, {
      totalSources: 2,
      totalChunks: 4,
      embeddedChunks: 3,
    });
    expect(txt).toContain('[Vault RAG Index] sources=2, chunks=4, embeddedChunks=3');
    expect(txt).toContain('[EMBEDDING:ERROR] evt.309');
  });

  it('records embedding success (hybrid_rrf) and embedding failure fallback (bm25) in retrieveVaultRagChunks', async () => {
    const okRes = await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: 'bge-m3 向量检索 RAG',
      embeddingConfig: {
        enabled: true,
        baseURL: 'http://localhost:11434/v1',
        apiKey: '',
        model: 'bge-m3',
        embedFn: async (texts) => texts.map((_, idx) => [1, idx === 0 ? 0.9 : 0.8, 0.2]),
      },
    });
    expect(okRes.stats.retrievalMode).toBe('hybrid_rrf');

    const logsAfterOk = listAiTraceLogs({ categories: ['embedding', 'rag'], order: 'asc' }).entries;
    expect(logsAfterOk.some((l) => l.category === 'embedding' && l.status === 'ok')).toBe(true);
    expect(logsAfterOk.some((l) => l.category === 'rag' && l.status === 'ok')).toBe(true);

    clearAiTraceLogs();
    await db.update(careerRagChunks).set({ embeddingJson: null, embeddingModel: '' });

    const failRes = await retrieveVaultRagChunks({
      userId: TEST_USER_ID,
      query: 'bge-m3 向量检索 RAG',
      embeddingConfig: {
        enabled: true,
        baseURL: 'http://localhost:11434/v1',
        apiKey: '',
        model: 'bge-m3',
        embedFn: async () => {
          throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
        },
      },
    });
    expect(failRes.stats.retrievalMode).toBe('bm25');

    const logsAfterFail = listAiTraceLogs({ categories: ['embedding', 'rag'], order: 'asc' }).entries;
    const embErr = logsAfterFail.find((l) => l.category === 'embedding');
    const ragFallback = logsAfterFail.find((l) => l.category === 'rag');
    expect(embErr?.status).toBe('error');
    expect(String(embErr?.detail?.errorMessage)).toContain('ECONNREFUSED');
    expect(ragFallback?.status).toBe('fallback');
    expect(ragFallback?.detail?.retrievalMode).toBe('bm25');
  });

  it('serves JSON and plain-text logs via GET /api/career/ai-logs and clears via DELETE', async () => {
    recordAiTrace({
      category: 'llm',
      event: 'llm.done',
      status: 'ok',
      provider: 'ollama',
      model: 'qwen2.5:14b',
      baseURL: 'http://localhost:11434/v1',
      durationMs: 1450,
      summary: '模型调用完成 qwen2.5:14b（1450ms，输出 180 tok）',
      detail: { outputTokens: 180 },
    });

    const jsonReq = new NextRequest('http://127.0.0.1:30567/api/career/ai-logs?category=llm&limit=20');
    const jsonRes = await getAiLogs(jsonReq);
    expect(jsonRes.status).toBe(200);
    const jsonBody = (await jsonRes.json()) as {
      count: number;
      ragStats: { totalSources: number; totalChunks: number; embeddedChunks: number } | null;
      logs: Array<{ event: string; model?: string }>;
    };
    expect(jsonBody.count).toBe(1);
    expect(jsonBody.logs[0]?.model).toBe('qwen2.5:14b');

    const textReq = new NextRequest('http://127.0.0.1:30567/api/career/ai-logs?format=text');
    const textRes = await getAiLogs(textReq);
    expect(textRes.status).toBe(200);
    expect(textRes.headers.get('content-type')).toContain('text/plain');
    const textBody = await textRes.text();
    expect(textBody).toContain('qwen2.5:14b');
    expect(textBody).toContain('[LLM:OK] llm.done');

    const delReq = new NextRequest('http://127.0.0.1:30567/api/career/ai-logs', { method: 'DELETE' });
    const delRes = await deleteAiLogs(delReq);
    expect(delRes.status).toBe(200);
    expect(listAiTraceLogs().totalBuffered).toBe(0);
  });
});
