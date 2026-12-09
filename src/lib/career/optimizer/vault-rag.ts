import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerMasterRevisions, careerRagChunks } from '@/lib/db/schema-career';
import { conceptsOf } from '../lexicon';
import { listReferenceMaterials } from '../materials';
import { normalize } from '../text';
import type { Fact, RagChunkHit } from '../types';
import { recordAiTrace } from './ai-trace-log';
import {
  rerankRagCandidates,
  type RerankedCandidateResult,
  type RerankerConfig,
  type RerankerMode,
} from './rag-reranker';
import { getCachedLocalMaterialText } from './context';

export interface EmbeddingConfig {
  enabled: boolean;
  baseURL: string;
  apiKey: string;
  model: string;
  embedFn?: (texts: string[], config: EmbeddingConfig) => Promise<number[][]>;
}

const RAG_STOPWORDS = new Set([
  '我们',
  '你们',
  '他们',
  '自己',
  '进行',
  '通过',
  '实现',
  '支持',
  '负责',
  '相关',
  '以及',
  '或者',
  '工作',
  '项目',
  '系统',
  '平台',
  '产品',
  '能力',
  '方面',
  '主要',
  '其中',
]);

export function extractEmbeddingConfigFromRequest(request: NextRequest): EmbeddingConfig | undefined {
  const enabled = request.headers.get('x-embedding-enabled') === '1';
  if (!enabled) return undefined;
  const baseURL = (request.headers.get('x-embedding-base-url') || 'https://api.siliconflow.cn/v1').trim();
  const apiKey = (request.headers.get('x-embedding-api-key') || '').trim();
  const model = (request.headers.get('x-embedding-model') || 'BAAI/bge-m3').trim();
  return { enabled: true, baseURL, apiKey, model };
}

export function tokenizeForBm25(text: string): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const tokens: string[] = [];

  for (const c of conceptsOf(clean)) {
    const nc = normalize(c);
    if (nc.length >= 2) tokens.push(nc);
  }
  for (const tok of clean.match(/[A-Za-z][A-Za-z0-9._-]{1,28}/g) ?? []) {
    tokens.push(tok.toLowerCase());
  }
  for (const seg of clean.split(/[\s、，,。；;：:（）()【】「」"'`|/+\\\r\n]+/)) {
    const s = seg.trim();
    if (!s || !/^[\u4e00-\u9fff]{2,30}$/.test(s)) continue;
    if (s.length <= 6 && !RAG_STOPWORDS.has(s)) {
      tokens.push(normalize(s));
    }
    if (s.length >= 3) {
      for (let i = 0; i <= s.length - 2; i += 1) {
        const bg = s.slice(i, i + 2);
        if (!RAG_STOPWORDS.has(bg)) tokens.push(normalize(bg));
      }
    }
  }
  return tokens;
}

export function splitIntoSemanticChunks(input: {
  sourceTitle: string;
  rawText: string;
  maxChars?: number;
  overlapChars?: number;
}): Array<{ headingPath: string; content: string }> {
  const maxChars = Math.max(240, Math.min(900, input.maxChars ?? 520));
  const overlapChars = Math.max(0, Math.min(120, input.overlapChars ?? 60));
  const normalizedText = input.rawText.replace(/\r\n/g, '\n').trim();
  if (!normalizedText) return [];

  const headingStack: string[] = [input.sourceTitle.trim() || '文档'];
  const sections: Array<{ headingPath: string; body: string }> = [];
  let buf: string[] = [];

  const flushSection = () => {
    const body = buf.join('\n').trim();
    if (body) {
      sections.push({
        headingPath: headingStack.filter(Boolean).join(' > '),
        body,
      });
    }
    buf = [];
  };

  for (const line of normalizedText.split('\n')) {
    const trimmed = line.trim();
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      flushSection();
      const level = Math.min(4, Math.max(1, hMatch[1].length));
      headingStack.splice(level);
      headingStack[level] = hMatch[2].trim();
      continue;
    }
    if (!trimmed) {
      if (buf.length > 0 && buf[buf.length - 1] !== '') buf.push('');
      continue;
    }
    buf.push(trimmed);
  }
  flushSection();

  const chunks: Array<{ headingPath: string; content: string }> = [];
  for (const sec of sections) {
    const paras = sec.body.split(/\n{2,}/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    let current = '';
    for (const para of paras) {
      if (para.length > maxChars) {
        if (current) {
          chunks.push({ headingPath: sec.headingPath, content: current });
          current = '';
        }
        let cursor = 0;
        while (cursor < para.length) {
          const slice = para.slice(cursor, cursor + maxChars).trim();
          if (slice.length >= 12 || chunks.length === 0) {
            chunks.push({ headingPath: sec.headingPath, content: slice });
          }
          if (cursor + maxChars >= para.length) break;
          cursor += Math.max(100, maxChars - overlapChars);
        }
        continue;
      }

      if (current && current.length + para.length + 1 > maxChars) {
        chunks.push({ headingPath: sec.headingPath, content: current });
        const tail = overlapChars > 0 ? current.slice(-overlapChars).trim() : '';
        current = tail ? `${tail} ${para}` : para;
      } else {
        current = current ? `${current}\n${para}` : para;
      }
    }
    if (current && (current.length >= 12 || chunks.length === 0)) {
      chunks.push({ headingPath: sec.headingPath, content: current });
    }
  }

  return chunks;
}

function sha1Hash(raw: string): string {
  return createHash('sha1').update(raw).digest('hex');
}

interface DesiredChunk {
  sourceType: 'master_fact' | 'reference_material';
  sourceId: string;
  sourceTitle: string;
  positioning: string;
  headingPath: string;
  chunkIndex: number;
  content: string;
  tokenEstimate: number;
  terms: string[];
  contentHash: string;
}

/**
 * Incrementally synchronizes `career_rag_chunks` for `userId` across Master Resume facts
 * and all non-archived A-library reference materials. Only changed/new hashes are re-written.
 */
export async function ensureVaultRagIndex(userId: string): Promise<{
  totalSources: number;
  totalChunks: number;
  indexedNew: number;
  deletedOld: number;
}> {
  await dbReady;

  const [masterRows, matRes] = await Promise.all([
    db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    listReferenceMaterials(userId, { limit: 500 }),
  ]);

  const desired: DesiredChunk[] = [];
  const sourceIdsSeen = new Set<string>();

  // 1. Index Master Resume active facts grouped by section::group
  const latestMaster = masterRows[0];
  const masterFacts = Array.isArray(latestMaster?.facts) ? (latestMaster.facts as Fact[]) : [];
  const activeFacts = masterFacts.filter((f) => f && !f.archived && (f.confirmed || f.provisional));
  const factsByGroup = new Map<string, Fact[]>();
  for (const f of activeFacts) {
    if (f.section === '基本信息') continue;
    const key = `${f.section}::${f.group || f.section}`;
    const list = factsByGroup.get(key) ?? [];
    list.push(f);
    factsByGroup.set(key, list);
  }

  for (const [groupKey, groupFacts] of factsByGroup.entries()) {
    const first = groupFacts[0];
    const sourceId = `master:${groupKey}`;
    sourceIdsSeen.add(sourceId);
    const title = first.group || first.section;
    const headingPath = `${first.section} > ${title}`;
    const rawText = groupFacts.map((f) => f.text.trim()).filter(Boolean).join('\n');
    const pieces = splitIntoSemanticChunks({ sourceTitle: title, rawText, maxChars: 520, overlapChars: 40 });
    pieces.forEach((piece, idx) => {
      const terms = Array.from(new Set(tokenizeForBm25(`${headingPath} ${piece.content}`))).slice(0, 80);
      const contentHash = sha1Hash(`master_fact\0${sourceId}\0${piece.headingPath}\0${piece.content}`);
      desired.push({
        sourceType: 'master_fact',
        sourceId,
        sourceTitle: title,
        positioning: 'verified_work',
        headingPath: piece.headingPath || headingPath,
        chunkIndex: idx,
        content: piece.content,
        tokenEstimate: Math.ceil(piece.content.length / 1.8),
        terms,
        contentHash,
      });
    });
  }

  // 2. Index A-library Reference Materials (prefers full disk .md/.txt text)
  const activeMaterials = matRes.items.filter((m) => m.status !== 'archived');
  for (const mat of activeMaterials) {
    sourceIdsSeen.add(mat.id);
    const diskText = mat.relPath ? getCachedLocalMaterialText(mat.relPath) : '';
    const combinedRaw = [
      mat.title,
      mat.summary && `摘要：${mat.summary}`,
      diskText || mat.contentSnippet,
      mat.learningNotes && `补充笔记：${mat.learningNotes}`,
      mat.domains.length > 0 && `领域关键词：${mat.domains.join('、')}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const pieces = splitIntoSemanticChunks({
      sourceTitle: mat.title,
      rawText: combinedRaw,
      maxChars: 520,
      overlapChars: 60,
    });

    const roleTag =
      mat.positioning === 'verified_work'
        ? '亲历项目'
        : mat.positioning === 'domain_study'
          ? '行业参考'
          : '待分配素材';
    const domainTag = mat.domains.length > 0 ? `｜${mat.domains.slice(0, 3).join('/')}` : '';

    pieces.forEach((piece, idx) => {
      const terms = Array.from(
        new Set(
          tokenizeForBm25(
            `${mat.title} ${mat.category} ${mat.domains.join(' ')} ${piece.headingPath} ${piece.content}`,
          ),
        ),
      ).slice(0, 90);
      const contextualHeading = `[${roleTag}${domainTag}] ${piece.headingPath || mat.title}`;
      const contentHash = sha1Hash(
        `reference_material\0${mat.id}\0${mat.positioning}\0${contextualHeading}\0${piece.content}`,
      );
      desired.push({
        sourceType: 'reference_material',
        sourceId: mat.id,
        sourceTitle: mat.title,
        positioning: mat.positioning,
        headingPath: contextualHeading,
        chunkIndex: idx,
        content: piece.content,
        tokenEstimate: Math.ceil(piece.content.length / 1.8),
        terms,
        contentHash,
      });
    });
  }

  const existingRows = (await db
    .select({
      id: careerRagChunks.id,
      contentHash: careerRagChunks.contentHash,
    })
    .from(careerRagChunks)
    .where(eq(careerRagChunks.userId, userId))) as Array<{ id: string; contentHash: string }>;

  const desiredHashSet = new Set(desired.map((d) => d.contentHash));
  const existingHashSet = new Set(existingRows.map((r) => r.contentHash));

  const staleIds = existingRows.filter((r) => !desiredHashSet.has(r.contentHash)).map((r) => r.id);
  const toInsert = desired.filter((d) => !existingHashSet.has(d.contentHash));

  if (staleIds.length > 0 || toInsert.length > 0) {
    const now = new Date();
    db.transaction((tx: {
      delete: typeof db.delete;
      insert: typeof db.insert;
    }) => {
      for (let i = 0; i < staleIds.length; i += 200) {
        const batch = staleIds.slice(i, i + 200);
        tx.delete(careerRagChunks)
          .where(and(eq(careerRagChunks.userId, userId), inArray(careerRagChunks.id, batch)))
          .run();
      }
      for (let i = 0; i < toInsert.length; i += 50) {
        const batch = toInsert.slice(i, i + 50);
        tx.insert(careerRagChunks)
          .values(
            batch.map((c) => ({
              id: crypto.randomUUID(),
              userId,
              sourceType: c.sourceType,
              sourceId: c.sourceId,
              sourceTitle: c.sourceTitle,
              positioning: c.positioning,
              headingPath: c.headingPath,
              chunkIndex: c.chunkIndex,
              content: c.content,
              tokenEstimate: c.tokenEstimate,
              termsJson: JSON.stringify(c.terms),
              contentHash: c.contentHash,
              embeddingJson: null,
              embeddingModel: '',
              updatedAt: now,
            })),
          )
          .run();
      }
    });
  }

  return {
    totalSources: sourceIdsSeen.size,
    totalChunks: desired.length,
    indexedNew: toInsert.length,
    deletedOld: staleIds.length,
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

async function embedTextsOptional(
  texts: string[],
  config: EmbeddingConfig,
): Promise<number[][] | null> {
  if (texts.length === 0) return [];
  const startedAt = Date.now();
  const cleanBase = config.baseURL.replace(/\/+$/, '');
  if (config.embedFn) {
    try {
      const vecs = await config.embedFn(texts, config);
      recordAiTrace({
        category: 'embedding',
        event: 'embedding.request',
        status: 'ok',
        model: config.model,
        baseURL: cleanBase || 'custom-embedFn',
        durationMs: Date.now() - startedAt,
        summary: `自定义向量函数成功（${texts.length} 条文本）`,
        detail: {
          textsCount: texts.length,
          vectorsCount: vecs.length,
          dimensions: vecs[0]?.length ?? 0,
        },
      });
      return vecs;
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : String(err);
      recordAiTrace({
        category: 'embedding',
        event: 'embedding.request',
        status: 'error',
        model: config.model,
        baseURL: cleanBase || 'custom-embedFn',
        durationMs: Date.now() - startedAt,
        summary: `自定义向量函数异常：${errMessage}`.slice(0, 180),
        detail: {
          textsCount: texts.length,
          errorName: err instanceof Error ? err.name : 'Error',
          errorMessage: errMessage,
        },
      });
      return null;
    }
  }
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(cleanBase);
  if (!config.apiKey && !isLocal) {
    recordAiTrace({
      category: 'embedding',
      event: 'embedding.request',
      status: 'fallback',
      model: config.model,
      baseURL: cleanBase,
      durationMs: Date.now() - startedAt,
      summary: '跳过远程向量请求：未配置 Embedding API Key',
      detail: { textsCount: texts.length },
    });
    return null;
  }

  const endpoint = cleanBase.includes('generativelanguage.googleapis.com')
    ? `${cleanBase}/models/${encodeURIComponent(config.model)}:embedContent`
    : `${cleanBase}/embeddings`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    if (cleanBase.includes('generativelanguage.googleapis.com')) {
      const vectors: number[][] = [];
      for (const text of texts) {
        const res = await fetch(
          `${cleanBase}/models/${encodeURIComponent(config.model)}:embedContent?key=${encodeURIComponent(config.apiKey)}`,
          {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content: { parts: [{ text: text.slice(0, 2000) }] },
            }),
          },
        );
        if (!res.ok) {
          const httpError =
            typeof res.text === 'function' ? (await res.text().catch(() => '')).slice(0, 200) : '';
          recordAiTrace({
            category: 'embedding',
            event: 'embedding.request',
            status: 'error',
            model: config.model,
            baseURL: cleanBase,
            durationMs: Date.now() - startedAt,
            summary: `向量请求失败 HTTP ${res.status}`,
            detail: { endpoint, httpStatus: res.status, httpError, textsCount: texts.length },
          });
          return null;
        }
        const json = (await res.json()) as { embedding?: { values?: number[] } };
        if (!Array.isArray(json.embedding?.values)) {
          recordAiTrace({
            category: 'embedding',
            event: 'embedding.request',
            status: 'error',
            model: config.model,
            baseURL: cleanBase,
            durationMs: Date.now() - startedAt,
            summary: '向量响应缺少 embedding.values 字段',
            detail: { endpoint, textsCount: texts.length },
          });
          return null;
        }
        vectors.push(json.embedding.values);
      }
      recordAiTrace({
        category: 'embedding',
        event: 'embedding.request',
        status: 'ok',
        model: config.model,
        baseURL: cleanBase,
        durationMs: Date.now() - startedAt,
        summary: `向量请求成功（${vectors.length} 条，${vectors[0]?.length ?? 0} 维）`,
        detail: {
          endpoint,
          textsCount: texts.length,
          vectorsCount: vectors.length,
          dimensions: vectors[0]?.length ?? 0,
        },
      });
      return vectors;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        input: texts.map((t) => t.slice(0, 2000)),
      }),
    });
    if (!res.ok) {
      const httpError =
        typeof res.text === 'function' ? (await res.text().catch(() => '')).slice(0, 200) : '';
      recordAiTrace({
        category: 'embedding',
        event: 'embedding.request',
        status: 'error',
        model: config.model,
        baseURL: cleanBase,
        durationMs: Date.now() - startedAt,
        summary: `向量请求失败 HTTP ${res.status}`,
        detail: { endpoint, httpStatus: res.status, httpError, textsCount: texts.length },
      });
      return null;
    }
    const json = (await res.json()) as { data?: Array<{ index: number; embedding: number[] }> };
    if (!Array.isArray(json.data)) {
      recordAiTrace({
        category: 'embedding',
        event: 'embedding.request',
        status: 'error',
        model: config.model,
        baseURL: cleanBase,
        durationMs: Date.now() - startedAt,
        summary: '向量响应格式异常：缺少 data 数组',
        detail: { endpoint, textsCount: texts.length },
      });
      return null;
    }
    const result = json.data
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((item) => item.embedding);
    recordAiTrace({
      category: 'embedding',
      event: 'embedding.request',
      status: 'ok',
      model: config.model,
      baseURL: cleanBase,
      durationMs: Date.now() - startedAt,
      summary: `向量请求成功（${result.length} 条，${result[0]?.length ?? 0} 维）`,
      detail: {
        endpoint,
        textsCount: texts.length,
        vectorsCount: result.length,
        dimensions: result[0]?.length ?? 0,
      },
    });
    return result;
  } catch (err) {
    const timedOut =
      (err instanceof Error && err.name === 'AbortError') || controller.signal.aborted;
    const errorMessage = err instanceof Error ? err.message : String(err);
    recordAiTrace({
      category: 'embedding',
      event: 'embedding.request',
      status: 'error',
      model: config.model,
      baseURL: cleanBase,
      durationMs: Date.now() - startedAt,
      summary: timedOut
        ? '向量请求超时（8000ms），将降级回本地 BM25'
        : `向量请求异常：${errorMessage}`.slice(0, 180),
      detail: {
        endpoint,
        timedOut,
        timeoutMs: 8000,
        errorName: err instanceof Error ? err.name : 'Error',
        errorMessage,
        textsCount: texts.length,
      },
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getVaultRagStats(userId: string): Promise<{
  totalSources: number;
  totalChunks: number;
  embeddedChunks: number;
}> {
  await dbReady;
  const rows = (await db
    .select({
      sourceId: careerRagChunks.sourceId,
      embeddingJson: careerRagChunks.embeddingJson,
    })
    .from(careerRagChunks)
    .where(eq(careerRagChunks.userId, userId))) as Array<{
    sourceId: string;
    embeddingJson: string | null;
  }>;
  const sources = new Set(rows.map((r) => r.sourceId));
  const embeddedChunks = rows.filter((r) => Boolean(r.embeddingJson)).length;
  return {
    totalSources: sources.size,
    totalChunks: rows.length,
    embeddedChunks,
  };
}

const CHUNK_HAS_METRIC_RE = /\d+(?:\.\d+)?\s*(?:%|倍|万|亿|千|个|家|天|小时|分钟|ms|秒|条|次|人|单|仓|台)/i;

/**
 * Retrieves top-K semantic chunks from `career_rag_chunks` using:
 * 1) Metadata filtering (positioning, domainFilter, excludeSourceIds, requireMetrics)
 * 2) True Dual-Channel Full-Vault Recall (BM25 + full-vault cached Dense Vectors fused via RRF)
 * 3) Pluggable Reranker (RankLLM / Cross-Encoder / Local Structural MMR)
 * 4) Relevance threshold cutoff + Small-to-Big adjacent neighbor expansion
 */
export async function retrieveVaultRagChunks(input: {
  userId: string;
  query: string;
  topK?: number;
  positioningFilter?: string[];
  sourceTypeFilter?: 'master_fact' | 'reference_material';
  domainFilter?: string[];
  excludeSourceIds?: string[];
  requireMetrics?: boolean;
  minScoreThreshold?: number;
  pinnedMaterialIds?: string[];
  embeddingConfig?: EmbeddingConfig;
  rerankerConfig?: RerankerConfig;
  maxChunksPerSource?: number;
  expandNeighbors?: boolean;
  skipIndexSync?: boolean;
}): Promise<{
  hits: RagChunkHit[];
  stats: {
    totalSources: number;
    totalChunks: number;
    retrievalMode: 'bm25' | 'hybrid_rrf';
    rerankMode: RerankerMode;
    filteredOutCount: number;
    droppedBelowThreshold: number;
    neighborExpandedCount: number;
  };
}> {
  const ragStartedAt = Date.now();
  const indexStats = input.skipIndexSync
    ? {
        totalSources: 0,
        totalChunks: 0,
        indexedNew: 0,
        deletedOld: 0,
      }
    : await ensureVaultRagIndex(input.userId);
  const allRows = (await db
    .select()
    .from(careerRagChunks)
    .where(eq(careerRagChunks.userId, input.userId))) as Array<typeof careerRagChunks.$inferSelect>;

  const effectiveTotalSources =
    indexStats.totalSources || new Set(allRows.map((r) => r.sourceId)).size;
  const effectiveTotalChunks = indexStats.totalChunks || allRows.length;

  const posSet = input.positioningFilter?.length ? new Set(input.positioningFilter) : null;
  const excludeSet = input.excludeSourceIds?.length
    ? new Set(input.excludeSourceIds.map((x) => x.trim()).filter(Boolean))
    : null;
  const domainFilterNorm = input.domainFilter?.length
    ? input.domainFilter.map((d) => normalize(d)).filter(Boolean)
    : null;

  const candidates = allRows.filter((row) => {
    if (input.sourceTypeFilter && row.sourceType !== input.sourceTypeFilter) return false;
    if (posSet && !posSet.has(row.positioning)) return false;
    if (excludeSet && excludeSet.has(row.sourceId)) return false;
    if (domainFilterNorm && domainFilterNorm.length > 0) {
      const hay = normalize(`${row.headingPath} ${row.termsJson} ${row.content}`);
      if (!domainFilterNorm.some((dfItem) => hay.includes(dfItem))) return false;
    }
    if (input.requireMetrics && !CHUNK_HAS_METRIC_RE.test(row.content)) return false;
    return true;
  });

  const filteredOutCount = Math.max(0, allRows.length - candidates.length);

  if (candidates.length === 0) {
    return {
      hits: [],
      stats: {
        totalSources: effectiveTotalSources,
        totalChunks: effectiveTotalChunks,
        retrievalMode: 'bm25',
        rerankMode: input.rerankerConfig?.mode ?? 'local_structural',
        filteredOutCount,
        droppedBelowThreshold: 0,
        neighborExpandedCount: 0,
      },
    };
  }

  const queryTerms = tokenizeForBm25(input.query);
  const queryConcepts = new Set(Array.from(conceptsOf(input.query)).map((c) => normalize(c)));
  const pinnedSet = new Set((input.pinnedMaterialIds ?? []).map((x) => x.trim()).filter(Boolean));
  const topK = Math.max(1, Math.min(24, input.topK ?? 10));
  const maxPerSource = Math.max(1, Math.min(4, input.maxChunksPerSource ?? 2));

  // Build document frequency (DF) for BM25
  const N = candidates.length;
  const df = new Map<string, number>();
  let totalDocLen = 0;
  const parsedTerms = candidates.map((row) => {
    let arr: string[] = [];
    try {
      arr = JSON.parse(row.termsJson) as string[];
    } catch {
      arr = tokenizeForBm25(row.content);
    }
    totalDocLen += Math.max(1, arr.length);
    const unique = new Set(arr);
    for (const t of unique) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
    return arr;
  });

  const avgdl = totalDocLen / Math.max(1, N);
  const k1 = 1.5;
  const b = 0.75;

  const bm25Scored = candidates.map((row, idx) => {
    const terms = parsedTerms[idx];
    const dl = Math.max(1, terms.length);
    const tfMap = new Map<string, number>();
    for (const t of terms) tfMap.set(t, (tfMap.get(t) ?? 0) + 1);

    let bm25 = 0;
    for (const qt of new Set(queryTerms)) {
      const tf = tfMap.get(qt) ?? 0;
      if (tf === 0) continue;
      const docFreq = df.get(qt) ?? 1;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      bm25 += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * dl) / avgdl));
    }

    const headNorm = normalize(row.headingPath);
    for (const qc of queryConcepts) {
      if (qc && headNorm.includes(qc)) bm25 += 2.2;
    }
    if (bm25 > 0 && row.positioning === 'verified_work') bm25 += 0.35;
    if (pinnedSet.has(row.sourceId)) bm25 = bm25 * 1.25 + 3.0;

    return { row, bm25 };
  });

  bm25Scored.sort((aItem, bItem) => bItem.bm25 - aItem.bm25);

  let retrievalMode: 'bm25' | 'hybrid_rrf' = 'bm25';
  let shortlistCount = 0;
  let missingVecCount = 0;
  const baseScores = new Map<string, number>(bm25Scored.map((item) => [item.row.id, item.bm25]));
  const rowById = new Map(candidates.map((r) => [r.id, r]));
  let recallPoolIds: string[] = bm25Scored.slice(0, 32).map((x) => x.row.id);

  // True Dual-Channel Full-Vault Recall:
  // Scan ALL cached candidate vectors (no BM25 Top-48 blindfold!), embed missing chunks up to budget, then union RRF.
  if (input.embeddingConfig?.enabled || input.embeddingConfig?.embedFn) {
    const targetModel = input.embeddingConfig!.model;
    const vecByRowId = new Map<string, number[]>();
    const unembeddedRows: typeof candidates = [];

    for (const r of candidates) {
      if (r.embeddingJson && r.embeddingModel === targetModel) {
        try {
          const parsed = JSON.parse(r.embeddingJson) as number[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            vecByRowId.set(r.id, parsed);
            continue;
          }
        } catch {
          // treat corrupted JSON as missing
        }
      }
      unembeddedRows.push(r);
    }

    // Prioritize pinned & high-BM25 missing chunks first, capped at 32 per call so latency stays bounded
    const bm25Order = new Map(bm25Scored.map((item, idx) => [item.row.id, idx]));
    const missingVecRows = unembeddedRows
      .slice()
      .sort((a, bItem) => {
        const ap = pinnedSet.has(a.sourceId) ? -1000 : 0;
        const bp = pinnedSet.has(bItem.sourceId) ? -1000 : 0;
        return ap + (bm25Order.get(a.id) ?? 999) - (bp + (bm25Order.get(bItem.id) ?? 999));
      })
      .slice(0, 32);

    missingVecCount = missingVecRows.length;
    shortlistCount = candidates.length;

    const queryAndDocs = await embedTextsOptional(
      [input.query, ...missingVecRows.map((r) => `${r.headingPath}\n${r.content}`)],
      input.embeddingConfig!,
    );

    if (queryAndDocs && queryAndDocs.length === missingVecRows.length + 1) {
      const queryVec = queryAndDocs[0];
      if (missingVecRows.length > 0) {
        db.transaction((tx: { update: typeof db.update }) => {
          missingVecRows.forEach((r, idx) => {
            const vec = queryAndDocs[idx + 1];
            if (Array.isArray(vec) && vec.length > 0) {
              vecByRowId.set(r.id, vec);
              tx.update(careerRagChunks)
                .set({
                  embeddingJson: JSON.stringify(vec),
                  embeddingModel: targetModel,
                })
                .where(eq(careerRagChunks.id, r.id))
                .run();
            }
          });
        });
      }

      const vecRanked = candidates
        .filter((r) => vecByRowId.has(r.id))
        .map((r) => ({
          id: r.id,
          sim: cosineSimilarity(queryVec, vecByRowId.get(r.id)!),
        }))
        .sort((aItem, bItem) => bItem.sim - aItem.sim);

      const vecRankMap = new Map(vecRanked.map((item, idx) => [item.id, idx + 1]));
      const vecSimMap = new Map(vecRanked.map((item) => [item.id, item.sim]));
      const bm25RankMap = new Map(bm25Scored.map((item, idx) => [item.row.id, idx + 1]));

      const unionIds = new Set<string>([
        ...bm25Scored.slice(0, 24).map((x) => x.row.id),
        ...vecRanked.slice(0, 24).map((x) => x.id),
        ...candidates.filter((r) => pinnedSet.has(r.sourceId)).map((r) => r.id),
      ]);
      recallPoolIds = Array.from(unionIds);

      retrievalMode = 'hybrid_rrf';
      for (const id of recallPoolIds) {
        const rBm = bm25RankMap.get(id) ?? candidates.length + 1;
        const rVec = vecRankMap.get(id) ?? candidates.length + 1;
        const sim = vecSimMap.get(id) ?? 0;
        const row = rowById.get(id);
        const pinBoost = row && pinnedSet.has(row.sourceId) ? 1.25 : 1.0;
        const rrf = (1 / (60 + rBm) + 1 / (60 + rVec) + Math.max(0, sim) * 0.015) * pinBoost;
        baseScores.set(id, Number((rrf * 1000).toFixed(4)));
      }
    }
  }

  // Also ensure pinned rows appear in recallPool even under BM25-only mode
  for (const r of candidates) {
    if (pinnedSet.has(r.sourceId) && !recallPoolIds.includes(r.id)) {
      recallPoolIds.push(r.id);
    }
  }

  // Relevance threshold filtering: drop zero-evidence noise unless pinned or score clears floor
  const minFloor =
    typeof input.minScoreThreshold === 'number'
      ? input.minScoreThreshold
      : retrievalMode === 'hybrid_rrf'
        ? 0.01
        : queryTerms.length > 0 || queryConcepts.size > 0
          ? 0.05
          : 0;

  const filteredPoolIds = recallPoolIds.filter((id) => {
    const row = rowById.get(id);
    if (!row) return false;
    if (pinnedSet.has(row.sourceId)) return true;
    return (baseScores.get(id) ?? 0) >= minFloor;
  });

  const droppedBelowThreshold = Math.max(0, recallPoolIds.length - filteredPoolIds.length);
  const rerankPoolIds =
    filteredPoolIds.length > 0
      ? filteredPoolIds
      : minFloor > 0 && typeof input.minScoreThreshold !== 'number'
        ? []
        : recallPoolIds.slice(0, topK);

  const rerankCandidates = rerankPoolIds
    .map((id) => rowById.get(id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .slice(0, 24)
    .map((row) => ({
      id: row.id,
      sourceType: row.sourceType as 'master_fact' | 'reference_material',
      sourceId: row.sourceId,
      sourceTitle: row.sourceTitle,
      positioning: row.positioning,
      headingPath: row.headingPath,
      content: row.content,
      baseScore: baseScores.get(row.id) ?? 0,
      pinned: pinnedSet.has(row.sourceId),
    }));

  const rerankedRes = await rerankRagCandidates({
    query: input.query,
    candidates: rerankCandidates,
    config: input.rerankerConfig,
  });

  const rerankedById = new Map<string, RerankedCandidateResult>(
    rerankedRes.ranked.map((r) => [r.id, r]),
  );
  const sortedAll = rerankedRes.ranked
    .map((r) => rowById.get(r.id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r));

  // Diversity-aware selection: ensure pinned materials get at least 1 chunk, then cap per source
  const chosen: typeof candidates = [];
  const countPerSource = new Map<string, number>();

  for (const pinnedId of pinnedSet) {
    const firstMatch = sortedAll.find((r) => r.sourceId === pinnedId);
    if (firstMatch && chosen.length < topK) {
      chosen.push(firstMatch);
      countPerSource.set(pinnedId, 1);
    }
  }

  for (const row of sortedAll) {
    if (chosen.length >= topK) break;
    if (chosen.some((c) => c.id === row.id)) continue;
    const cap = pinnedSet.has(row.sourceId) ? Math.min(3, maxPerSource + 1) : maxPerSource;
    const used = countPerSource.get(row.sourceId) ?? 0;
    if (used >= cap) continue;
    chosen.push(row);
    countPerSource.set(row.sourceId, used + 1);
  }

  // Optional Small-to-Big adjacent neighbor window merging for top chosen chunks
  const neighborMap = new Map<string, { content: string; expandedCount: number }>();
  let neighborExpandedCount = 0;
  if (input.expandNeighbors && chosen.length > 0) {
    const bySource = new Map<string, Array<typeof careerRagChunks.$inferSelect>>();
    for (const r of allRows) {
      const list = bySource.get(r.sourceId) ?? [];
      list.push(r);
      bySource.set(r.sourceId, list);
    }
    for (const list of bySource.values()) {
      list.sort((a, bItem) => a.chunkIndex - bItem.chunkIndex);
    }
    for (const row of chosen.slice(0, 6)) {
      const siblings = bySource.get(row.sourceId) ?? [];
      if (siblings.length <= 1) continue;
      const windowRows = siblings.filter(
        (s) => Math.abs(s.chunkIndex - row.chunkIndex) <= 1,
      );
      if (windowRows.length <= 1) continue;
      const mergedText = windowRows
        .map((w) => w.content.trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, 1200);
      if (mergedText.length > row.content.length) {
        const extra = windowRows.length - 1;
        neighborMap.set(row.id, { content: mergedText, expandedCount: extra });
        neighborExpandedCount += extra;
      }
    }
  }

  const hits: RagChunkHit[] = chosen.map((row) => {
    const rr = rerankedById.get(row.id);
    const expanded = neighborMap.get(row.id);
    return {
      chunkId: row.id,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      sourceTitle: row.sourceTitle,
      positioning: row.positioning,
      headingPath: row.headingPath,
      content: expanded?.content ?? row.content,
      score: Number((baseScores.get(row.id) ?? 0).toFixed(3)),
      retrievalMode,
      ...(rr ? { rerankScore: rr.rerankScore, rerankMode: rr.rerankMode } : {}),
      ...(expanded ? { expandedNeighborCount: expanded.expandedCount } : {}),
    };
  });

  const embeddingRequested = Boolean(input.embeddingConfig?.enabled || input.embeddingConfig?.embedFn);
  const topSources = Array.from(new Set(hits.map((h) => h.sourceTitle))).slice(0, 4);
  recordAiTrace({
    category: 'rag',
    event: 'rag.retrieve',
    status: embeddingRequested && retrievalMode !== 'hybrid_rrf' ? 'fallback' : 'ok',
    model: input.embeddingConfig?.model,
    baseURL: input.embeddingConfig?.baseURL,
    durationMs: Date.now() - ragStartedAt,
    summary:
      retrievalMode === 'hybrid_rrf'
        ? `RAG 全库双路召回 + ${rerankedRes.appliedMode} 精排命中 ${hits.length} 条切片`
        : embeddingRequested
          ? `已开启向量但调用失败，降级回本地 BM25 + ${rerankedRes.appliedMode}（命中 ${hits.length} 条）`
          : `RAG BM25 + ${rerankedRes.appliedMode} 精排命中 ${hits.length} 条切片`,
    detail: {
      retrievalMode,
      rerankMode: rerankedRes.appliedMode,
      embeddingEnabled: Boolean(input.embeddingConfig?.enabled),
      totalChunks: effectiveTotalChunks,
      filteredOutCount,
      droppedBelowThreshold,
      neighborExpandedCount,
      shortlistCount,
      missingVecCount,
      hitsCount: hits.length,
      topSources,
    },
  });

  return {
    hits,
    stats: {
      totalSources: effectiveTotalSources,
      totalChunks: effectiveTotalChunks,
      retrievalMode,
      rerankMode: rerankedRes.appliedMode,
      filteredOutCount,
      droppedBelowThreshold,
      neighborExpandedCount,
    },
  };
}

/**
 * Splits a multi-requirement JD into 3-5 focused sub-queries, runs RAG v2 per sub-query,
 * and aggregates deduplicated evidence across all dimensions.
 */
export async function retrieveMultiQueryVaultRag(input: {
  userId: string;
  jobTitle: string;
  jdText: string;
  pinnedMaterialIds?: string[];
  embeddingConfig?: EmbeddingConfig;
  rerankerConfig?: RerankerConfig;
  topK?: number;
}): Promise<{
  hits: RagChunkHit[];
  subQueries: string[];
  rerankMode: RerankerMode;
}> {
  const indexStats = await ensureVaultRagIndex(input.userId);
  if (indexStats.totalChunks === 0) {
    return {
      hits: [],
      subQueries: [],
      rerankMode: input.rerankerConfig?.mode ?? 'local_structural',
    };
  }

  const jdLines = input.jdText
    .replace(/\r\n/g, '\n')
    .split(/[\n；;。]/)
    .map((line) => line.replace(/^\s*(?:\d+[.、)）]|[-*•])\s*/, '').trim())
    .filter((line) => line.length >= 10 && line.length <= 160);

  const subQueries: string[] = [input.jobTitle.trim()].filter(Boolean);
  for (const line of jdLines) {
    if (subQueries.length >= 4) break;
    if (!subQueries.some((q) => q === line)) subQueries.push(`${input.jobTitle} ${line}`.trim());
  }
  if (subQueries.length === 0 && input.jdText.trim()) {
    subQueries.push(input.jdText.trim().slice(0, 400));
  }

  const perQueryResults = await Promise.all(
    subQueries.map((q) =>
      retrieveVaultRagChunks({
        userId: input.userId,
        query: q,
        topK: 6,
        pinnedMaterialIds: input.pinnedMaterialIds,
        embeddingConfig: input.embeddingConfig,
        rerankerConfig: input.rerankerConfig,
        maxChunksPerSource: 2,
        expandNeighbors: true,
        skipIndexSync: true,
      }),
    ),
  );

  const merged = new Map<string, RagChunkHit>();
  let appliedRerankMode: RerankerMode = input.rerankerConfig?.mode ?? 'local_structural';
  for (const res of perQueryResults) {
    appliedRerankMode = res.stats.rerankMode;
    for (const hit of res.hits) {
      const prev = merged.get(hit.chunkId);
      const rankScore = hit.rerankScore ?? hit.score;
      const prevScore = prev ? (prev.rerankScore ?? prev.score) : -1;
      if (!prev || rankScore > prevScore) {
        merged.set(hit.chunkId, hit);
      }
    }
  }

  const topK = Math.max(4, Math.min(20, input.topK ?? 12));
  const sorted = Array.from(merged.values())
    .sort((a, bItem) => (bItem.rerankScore ?? bItem.score) - (a.rerankScore ?? a.score))
    .slice(0, topK);

  return {
    hits: sorted,
    subQueries,
    rerankMode: appliedRerankMode,
  };
}

/** Expands neighboring sequential chunks of a specific document or master experience group. */
export async function expandRagDocumentNeighbors(input: {
  userId: string;
  sourceId: string;
  limit?: number;
}): Promise<RagChunkHit[]> {
  await ensureVaultRagIndex(input.userId);
  const rows = (await db
    .select()
    .from(careerRagChunks)
    .where(and(eq(careerRagChunks.userId, input.userId), eq(careerRagChunks.sourceId, input.sourceId)))
    .orderBy(asc(careerRagChunks.chunkIndex))
    .limit(Math.max(1, Math.min(12, input.limit ?? 6)))) as Array<typeof careerRagChunks.$inferSelect>;

  return rows.map((row) => ({
    chunkId: row.id,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    sourceTitle: row.sourceTitle,
    positioning: row.positioning,
    headingPath: row.headingPath,
    content: row.content,
    score: 1,
    retrievalMode: 'bm25',
  }));
}
