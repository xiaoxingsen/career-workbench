import type { NextRequest } from 'next/server';
import { conceptsOf } from '../lexicon';
import { normalize } from '../text';
import { recordAiTrace } from './ai-trace-log';
import { RERANKER_PRESETS, type RerankerMode } from './rag-reranker-presets';

export { RERANKER_PRESETS, type RerankerMode };

export interface RerankerConfig {
  mode: RerankerMode;
  provider?: string;
  baseURL?: string;
  apiKey?: string;
  model?: string;
  useChatModel?: boolean;
  windowSize?: number;
  stepSize?: number;
  completeRankLlmFn?: (prompt: string, config: RerankerConfig) => Promise<string>;
  crossEncoderFn?: (query: string, docs: string[], config: RerankerConfig) => Promise<number[]>;
}

export interface RerankCandidateItem {
  id: string;
  sourceType: 'master_fact' | 'reference_material';
  sourceId: string;
  sourceTitle: string;
  positioning: string;
  headingPath: string;
  content: string;
  baseScore: number;
  pinned?: boolean;
}

export interface RerankedCandidateResult extends RerankCandidateItem {
  rerankScore: number;
  rerankMode: RerankerMode;
}

const METRIC_EVIDENCE_RE =
  /(?:\d+(?:\.\d+)?\s*(?:%|倍|万|亿|千|个|家|天|小时|分钟|ms|秒|条|次|人|单|仓|台)|提升|降低|缩短|覆盖|命中率|准确率|幻觉率|状态机|幂等|闭环|评测集)/i;

const BOILERPLATE_RE =
  /(?:目录|致谢|简介概述|更新记录|版本历史|联系方式|免责声明|引言部分|参考链接|版权所有)/;

export function extractRerankerConfigFromRequest(
  request: NextRequest,
  fallbackChatConfig?: {
    provider?: string;
    baseURL?: string;
    apiKey?: string;
    model?: string;
  },
): RerankerConfig {
  const rawMode = (request.headers.get('x-reranker-mode') || '').trim();
  const mode: RerankerMode =
    rawMode === 'rankllm' || rawMode === 'cross_encoder' || rawMode === 'local_structural'
      ? rawMode
      : 'local_structural';

  const useChatModel = request.headers.get('x-reranker-use-chat-model') === '1';
  const rawBaseURL = (request.headers.get('x-reranker-base-url') || '').trim();
  const rawApiKey = (request.headers.get('x-reranker-api-key') || '').trim();
  const rawModel = (request.headers.get('x-reranker-model') || '').trim();
  const winRaw = Number(request.headers.get('x-reranker-window-size') || '');
  const windowSize = Number.isFinite(winRaw) && winRaw >= 4 ? Math.min(20, Math.floor(winRaw)) : 12;

  if (mode === 'rankllm' && (useChatModel || (!rawBaseURL && !rawModel))) {
    return {
      mode: 'rankllm',
      useChatModel: true,
      provider: fallbackChatConfig?.provider || 'openai',
      baseURL: fallbackChatConfig?.baseURL || '',
      apiKey: fallbackChatConfig?.apiKey || '',
      model: fallbackChatConfig?.model || '',
      windowSize,
    };
  }

  return {
    mode,
    useChatModel,
    provider: mode === 'rankllm' && useChatModel ? (fallbackChatConfig?.provider || 'openai') : 'openai',
    baseURL: rawBaseURL || (mode === 'rankllm' ? fallbackChatConfig?.baseURL : ''),
    apiKey: rawApiKey || (useChatModel ? fallbackChatConfig?.apiKey : ''),
    model: rawModel || (mode === 'rankllm' ? fallbackChatConfig?.model : 'BAAI/bge-reranker-v2-m3'),
    windowSize,
  };
}

function charBigrams(text: string): Set<string> {
  const clean = normalize(text).replace(/\s+/g, '');
  const set = new Set<string>();
  for (let i = 0; i <= clean.length - 2; i += 1) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Zero-latency structural + lexical + MMR reranker tailored to career vault chunks.
 * Runs synchronously in <2ms and also serves as the fallback when remote rerankers fail.
 */
export function rerankChunksLocally(
  query: string,
  candidates: RerankCandidateItem[],
): RerankedCandidateResult[] {
  if (candidates.length === 0) return [];

  const queryConcepts = Array.from(conceptsOf(query)).map((c) => normalize(c)).filter(Boolean);
  const queryTerms = Array.from(
    new Set(
      normalize(query)
        .split(/[\s、，,。；;：:（）()【】「」"'`|/+\\\r\n]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  );
  const maxBase = Math.max(0.0001, ...candidates.map((c) => c.baseScore));

  const scored = candidates.map((item) => {
    const bodyNorm = normalize(`${item.sourceTitle} ${item.headingPath} ${item.content}`);
    const headNorm = normalize(`${item.sourceTitle} ${item.headingPath}`);

    const normBase = Math.max(0, item.baseScore) / maxBase;

    let conceptHits = 0;
    for (const qc of queryConcepts) {
      if (qc && bodyNorm.includes(qc)) conceptHits += 1;
    }
    const conceptRatio = queryConcepts.length > 0 ? conceptHits / queryConcepts.length : 0;

    let exactTermHits = 0;
    let headingHits = 0;
    for (const qt of queryTerms) {
      if (bodyNorm.includes(qt)) exactTermHits += 1;
      if (headNorm.includes(qt)) headingHits += 1;
    }
    const termCoverage = queryTerms.length > 0 ? exactTermHits / queryTerms.length : 0;
    const headingBoost = queryTerms.length > 0 ? Math.min(1, (headingHits / Math.max(1, queryTerms.length)) * 1.4) : 0;

    const hasEvidence = METRIC_EVIDENCE_RE.test(item.content);
    const isBoilerplate = BOILERPLATE_RE.test(`${item.headingPath} ${item.content.slice(0, 60)}`);

    const authorityBonus =
      item.positioning === 'verified_work' || item.sourceType === 'master_fact'
        ? 0.14
        : item.positioning === 'portfolio_case'
          ? 0.08
          : 0.02;

    const score =
      normBase * 0.42 +
      conceptRatio * 0.24 +
      termCoverage * 0.14 +
      headingBoost * 0.1 +
      (hasEvidence ? 0.08 : 0) +
      authorityBonus +
      (item.pinned ? 0.12 : 0) -
      (isBoilerplate ? 0.12 : 0);

    return {
      item,
      rawScore: Number(Math.max(0, score).toFixed(4)),
      grams: charBigrams(item.content.slice(0, 320)),
    };
  });

  // Greedy MMR reordering so duplicate snippets from the same section get penalized
  const remaining = scored.slice().sort((a, b) => b.rawScore - a.rawScore);
  const selected: RerankedCandidateResult[] = [];
  const selectedGrams: Array<Set<string>> = [];

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestMmr = -Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let maxSim = 0;
      for (const prevGram of selectedGrams) {
        const sim = jaccardSimilarity(cand.grams, prevGram);
        if (sim > maxSim) maxSim = sim;
      }
      const mmrScore = cand.rawScore - 0.18 * maxSim;
      if (mmrScore > bestMmr) {
        bestMmr = mmrScore;
        bestIdx = i;
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    selectedGrams.push(picked.grams);
    selected.push({
      ...picked.item,
      rerankScore: Number(Math.max(0, bestMmr).toFixed(4)),
      rerankMode: 'local_structural',
    });
  }

  return selected;
}

/**
 * Parses RankLLM listwise permutation output like `[3] > [1] > [5] > [2] > [4]`
 * into deduplicated 0-based indices of length `windowSize`.
 */
export function parseRankLlmPermutation(rawText: string, windowSize: number): number[] {
  if (windowSize <= 0) return [];
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  const seen = new Set<number>();
  const order: number[] = [];

  // Prefer explicit bracketed tokens like `[3]` first
  const bracketMatches = cleaned.match(/\[\s*(\d{1,2})\s*\]/g) ?? [];
  for (const token of bracketMatches) {
    const n = Number(token.replace(/[^\d]/g, ''));
    if (Number.isInteger(n) && n >= 1 && n <= windowSize && !seen.has(n - 1)) {
      seen.add(n - 1);
      order.push(n - 1);
    }
  }

  // Fallback to standalone integers if brackets were omitted (e.g. "3 > 1 > 2")
  if (order.length < Math.min(2, windowSize)) {
    for (const token of cleaned.match(/\b(\d{1,2})\b/g) ?? []) {
      const n = Number(token);
      if (Number.isInteger(n) && n >= 1 && n <= windowSize && !seen.has(n - 1)) {
        seen.add(n - 1);
        order.push(n - 1);
      }
    }
  }

  for (let i = 0; i < windowSize; i += 1) {
    if (!seen.has(i)) order.push(i);
  }
  return order;
}

function buildRankLlmPrompt(query: string, passages: RerankCandidateItem[]): string {
  const formatted = passages
    .map((p, idx) => {
      const roleTag =
        p.sourceType === 'master_fact' || p.positioning === 'verified_work'
          ? '母稿已确认'
          : p.positioning === 'portfolio_case'
            ? '亲历素材'
            : '行业参考';
      const snippet = p.content.replace(/\s+/g, ' ').trim().slice(0, 340);
      return `[${idx + 1}] (${roleTag} | ${p.headingPath}) ${snippet}`;
    })
    .join('\n');

  return [
    `I will provide you with ${passages.length} candidate resume/project passages, each indicated by a numerical identifier [].`,
    `Rank them in descending order of usefulness and factual specificity for answering the query / job requirement below.`,
    `Prefer passages that directly address the target requirement with concrete product mechanics, rules, architecture, or verified metrics.`,
    ``,
    `Query: ${query.slice(0, 600)}`,
    ``,
    `Passages:`,
    formatted,
    ``,
    `Output ONLY the ranking sequence in exact format [id1] > [id2] > ... > [id${passages.length}] with no explanation.`,
  ].join('\n');
}

function isLocalEndpoint(baseURL: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(baseURL.trim());
}

async function callRankLlmCompletion(prompt: string, config: RerankerConfig): Promise<string> {
  if (config.completeRankLlmFn) {
    return config.completeRankLlmFn(prompt, config);
  }

  const cleanBase = (config.baseURL || '').replace(/\/+$/, '');
  const model = (config.model || '').trim();
  const apiKey = (config.apiKey || '').trim();
  const provider = (config.provider || 'openai').toLowerCase();

  if (!cleanBase || !model) {
    throw new Error('RankLLM 未配置模型地址或模型名称');
  }
  if (!apiKey && !isLocalEndpoint(cleanBase)) {
    throw new Error('RankLLM 未配置 API Key');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    if (provider === 'gemini' || cleanBase.includes('generativelanguage.googleapis.com')) {
      const res = await fetch(
        `${cleanBase}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0, maxOutputTokens: 160 },
          }),
        },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    if (provider === 'anthropic' || cleanBase.includes('api.anthropic.com')) {
      const endpoint = cleanBase.endsWith('/v1') ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`;
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 160,
          temperature: 0,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      return json.content?.find((c) => c.type === 'text')?.text ?? '';
    }

    const endpoint = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : `${cleanBase}/chat/completions`;
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 160,
        stream: false,
        messages: [
          {
            role: 'system',
            content: 'You are RankLLM, an accurate listwise passage ranker. Output only the ranked [id] permutation.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return json.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
  }
}

async function callCrossEncoderRerank(
  query: string,
  docs: string[],
  config: RerankerConfig,
): Promise<number[]> {
  if (config.crossEncoderFn) {
    return config.crossEncoderFn(query, docs, config);
  }
  const cleanBase = (config.baseURL || 'https://api.siliconflow.cn/v1').replace(/\/+$/, '');
  const model = (config.model || 'BAAI/bge-reranker-v2-m3').trim();
  const apiKey = (config.apiKey || '').trim();
  if (!apiKey && !isLocalEndpoint(cleanBase)) {
    throw new Error('Cross-Encoder 未配置 API Key');
  }

  const endpoint = cleanBase.endsWith('/rerank') ? cleanBase : `${cleanBase}/rerank`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        query: query.slice(0, 1000),
        documents: docs.map((d) => d.slice(0, 1200)),
        top_n: docs.length,
        return_documents: false,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as {
      results?: Array<{ index: number; relevance_score?: number; score?: number }>;
    };
    if (!Array.isArray(json.results)) throw new Error('响应缺少 results');
    const scores = new Array<number>(docs.length).fill(0);
    for (const r of json.results) {
      if (typeof r.index === 'number' && r.index >= 0 && r.index < docs.length) {
        scores[r.index] = Number(r.relevance_score ?? r.score ?? 0);
      }
    }
    return scores;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sliding-window RankLLM listwise permutation reranking (RankZephyr / RankGPT style).
 */
export async function rerankWithRankLlm(
  query: string,
  candidates: RerankCandidateItem[],
  config: RerankerConfig,
): Promise<{
  ranked: RerankedCandidateResult[];
  appliedMode: RerankerMode;
  fallbackReason?: string;
}> {
  const localFirst = rerankChunksLocally(query, candidates);
  if (localFirst.length <= 1) {
    return { ranked: localFirst, appliedMode: 'local_structural' };
  }

  const maxToRerank = Math.min(localFirst.length, 20);
  const windowSize = Math.max(4, Math.min(16, config.windowSize ?? 12));
  const stepSize = Math.max(2, Math.min(windowSize - 1, config.stepSize ?? Math.floor(windowSize / 2)));

  const working = localFirst.slice(0, maxToRerank);
  const tail = localFirst.slice(maxToRerank);

  try {
    // Bottom-up sliding window pass
    let end = working.length;
    while (end > 0) {
      const start = Math.max(0, end - windowSize);
      const winSlice = working.slice(start, end);
      if (winSlice.length >= 2) {
        const prompt = buildRankLlmPrompt(query, winSlice);
        const rawOrder = await callRankLlmCompletion(prompt, config);
        const perm = parseRankLlmPermutation(rawOrder, winSlice.length);
        const reorderedSlice = perm.map((idx) => winSlice[idx]);
        working.splice(start, winSlice.length, ...reorderedSlice);
      }
      if (start === 0) break;
      const nextEnd = Math.max(windowSize, end - stepSize);
      if (nextEnd >= end) break;
      end = nextEnd;
    }

    const total = working.length;
    const rankedTop: RerankedCandidateResult[] = working.map((item, idx) => ({
      ...item,
      rerankScore: Number((1 - (idx / Math.max(1, total)) * 0.78).toFixed(4)),
      rerankMode: 'rankllm',
    }));
    return {
      ranked: [...rankedTop, ...tail],
      appliedMode: 'rankllm',
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ranked: localFirst,
      appliedMode: 'local_structural',
      fallbackReason: reason,
    };
  }
}

export async function rerankRagCandidates(input: {
  query: string;
  candidates: RerankCandidateItem[];
  config?: RerankerConfig;
}): Promise<{
  ranked: RerankedCandidateResult[];
  appliedMode: RerankerMode;
  fallbackReason?: string;
  durationMs: number;
}> {
  const startedAt = Date.now();
  const mode = input.config?.mode ?? 'local_structural';

  if (input.candidates.length === 0) {
    return {
      ranked: [],
      appliedMode: mode,
      durationMs: 0,
    };
  }

  if (mode === 'rankllm') {
    const res = await rerankWithRankLlm(input.query, input.candidates, input.config!);
    const durationMs = Date.now() - startedAt;
    recordAiTrace({
      category: 'rag',
      event: 'rag.rerank',
      status: res.fallbackReason ? 'fallback' : 'ok',
      model: input.config?.model || 'rankllm',
      baseURL: input.config?.baseURL,
      durationMs,
      summary: res.fallbackReason
        ? `RankLLM 精排异常（${res.fallbackReason}），已降级回本地结构重排`
        : `RankLLM 列表精排完成（${Math.min(20, input.candidates.length)} 条候选 · top=${res.ranked[0]?.sourceTitle ?? ''}）`,
      detail: {
        mode,
        appliedMode: res.appliedMode,
        candidatesCount: input.candidates.length,
        windowSize: input.config?.windowSize ?? 12,
        fallbackReason: res.fallbackReason,
      },
    });
    return { ...res, durationMs };
  }

  if (mode === 'cross_encoder') {
    const localFirst = rerankChunksLocally(input.query, input.candidates);
    const shortlist = localFirst.slice(0, 24);
    try {
      const docs = shortlist.map((c) => `${c.headingPath}\n${c.content}`);
      const scores = await callCrossEncoderRerank(input.query, docs, input.config!);
      const rankedShort: RerankedCandidateResult[] = shortlist
        .map((item, idx) => ({
          ...item,
          rerankScore: Number((scores[idx] ?? item.rerankScore * 0.5).toFixed(4)),
          rerankMode: 'cross_encoder' as const,
        }))
        .sort((a, b) => b.rerankScore - a.rerankScore);
      const tail = localFirst.slice(24);
      const durationMs = Date.now() - startedAt;
      recordAiTrace({
        category: 'rag',
        event: 'rag.rerank',
        status: 'ok',
        model: input.config?.model,
        baseURL: input.config?.baseURL,
        durationMs,
        summary: `Cross-Encoder 精排完成（${shortlist.length} 条候选）`,
        detail: { mode, appliedMode: 'cross_encoder', candidatesCount: shortlist.length },
      });
      return {
        ranked: [...rankedShort, ...tail],
        appliedMode: 'cross_encoder',
        durationMs,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - startedAt;
      recordAiTrace({
        category: 'rag',
        event: 'rag.rerank',
        status: 'fallback',
        model: input.config?.model,
        baseURL: input.config?.baseURL,
        durationMs,
        summary: `Cross-Encoder 精排异常（${reason}），降级回本地结构重排`,
        detail: { mode, fallbackReason: reason },
      });
      return {
        ranked: localFirst,
        appliedMode: 'local_structural',
        fallbackReason: reason,
        durationMs,
      };
    }
  }

  const ranked = rerankChunksLocally(input.query, input.candidates);
  return {
    ranked,
    appliedMode: 'local_structural',
    durationMs: Date.now() - startedAt,
  };
}
