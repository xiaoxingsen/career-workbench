import { generateText, streamText, type LanguageModel, type LanguageModelUsage } from 'ai';
import { jsonrepair } from 'jsonrepair';
import { recordAiTrace } from './ai-trace-log';
import { findMetricPlaceholders, stripMetricPlaceholders } from './pm-rubric';
import {
  buildTelemetrySnapshot,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from './telemetry';

export const STREAM_IDLE_TIMEOUT_MS = 90_000;
export const STREAM_MAX_TOTAL_TIMEOUT_MS = 360_000;
export const DELTA_THROTTLE_MS = 85;

export function stripThinkBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export function parseJsonObjectRobust(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const candidate = raw.slice(start, end + 1);
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to jsonrepair for minor trailing commas / unescaped quotes
  }
  try {
    const repaired = jsonrepair(candidate);
    const parsed = JSON.parse(repaired);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Safely extracts and unescapes the partial string value of a JSON string field (like `replyMarkdown`)
 * while the model is still streaming its JSON response, enabling first-token live prose rendering.
 */
export function extractPartialJsonStringField(rawJson: string, fieldName: string): string {
  const keyRe = new RegExp(`"${fieldName}"\\s*:\\s*"`);
  const match = keyRe.exec(rawJson);
  if (!match) return '';

  let idx = match.index + match[0].length;
  let out = '';
  while (idx < rawJson.length) {
    const ch = rawJson[idx];
    if (ch === '\\') {
      if (idx + 1 >= rawJson.length) break;
      const next = rawJson[idx + 1];
      if (next === 'n') {
        out += '\n';
        idx += 2;
      } else if (next === 'r') {
        idx += 2;
      } else if (next === 't') {
        out += '\t';
        idx += 2;
      } else if (next === '"' || next === '\\' || next === '/') {
        out += next;
        idx += 2;
      } else if (next === 'u' && idx + 5 < rawJson.length) {
        const hex = rawJson.slice(idx + 2, idx + 6);
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out += String.fromCharCode(code);
          idx += 6;
        } else {
          out += next;
          idx += 2;
        }
      } else {
        out += next;
        idx += 2;
      }
      continue;
    }
    if (ch === '"') {
      break;
    }
    out += ch;
    idx += 1;
  }
  return out;
}

export function cleanBulletText(raw: string): { text: string; strippedPlaceholders: string[] } {
  const trimmed = raw.trim();
  const placeholders = findMetricPlaceholders(trimmed);
  const cleaned = placeholders.length > 0 ? stripMetricPlaceholders(trimmed) : trimmed;
  return { text: cleaned, strippedPlaceholders: placeholders };
}

function asObj(val: unknown): Record<string, unknown> | null {
  if (!val) return null;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function extractRawReasoningDelta(rawObj: Record<string, unknown> | null): string {
  if (!rawObj) return '';
  const choices = Array.isArray(rawObj.choices) ? rawObj.choices : [];
  const first = asObj(choices[0]);
  const delta = asObj(first?.delta);
  if (!delta) return '';
  if (typeof delta.reasoning_content === 'string') return delta.reasoning_content;
  if (typeof delta.reasoning === 'string') return delta.reasoning;
  return '';
}

export interface StreamPromptImageInput {
  dataUrl: string;
  mimeType?: string;
  name?: string;
}

export interface StreamModelPromptInput {
  model: LanguageModel;
  prompt: string;
  images?: StreamPromptImageInput[];
  modelMeta?: {
    provider?: string;
    modelId?: string;
    baseURL?: string;
  };
  customPricing?: Partial<CustomModelPricingOverride>;
  signal?: AbortSignal;
  startedAt?: number;
  reasoningHint?: string;
  fallbackGeneratingMsg?: string;
  detectSectionHint: (outputText: string) => string;
  extractLiveReply?: (outputText: string) => string;
  onStage?: (stage: 'reasoning' | 'generating', message: string, elapsedMs: number) => void;
  onDelta?: (delta: {
    phase: 'reasoning' | 'generating';
    reasoningDelta?: string;
    textDelta?: string;
    liveReplyMarkdown?: string;
    liveSectionHint: string;
    telemetry: HolisticTelemetrySnapshot;
  }) => void;
}

function parseDataUrlToImageParts(images?: StreamPromptImageInput[]): Array<{
  type: 'image';
  image: Buffer;
  mediaType: string;
}> {
  if (!Array.isArray(images) || images.length === 0) return [];
  const parts: Array<{ type: 'image'; image: Buffer; mediaType: string }> = [];
  for (const img of images) {
    if (!img || typeof img.dataUrl !== 'string') continue;
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(
      img.dataUrl.trim(),
    );
    if (!match) continue;
    const mediaType = (img.mimeType || match[1] || 'image/png').toLowerCase();
    parts.push({
      type: 'image',
      image: Buffer.from(match[2], 'base64'),
      mediaType,
    });
  }
  return parts;
}

export interface StreamModelPromptResult {
  outputText: string;
  reasoningText: string;
  telemetry: HolisticTelemetrySnapshot;
  thinkingSummary?: string;
}

export async function streamModelPromptWithTelemetry(
  input: StreamModelPromptInput,
): Promise<StreamModelPromptResult> {
  const startedAt = input.startedAt ?? Date.now();
  const modelId =
    input.modelMeta?.modelId ||
    (typeof input.model === 'object' && input.model && 'modelId' in input.model
      ? String((input.model as { modelId?: unknown }).modelId ?? '')
      : '');
  const provider =
    input.modelMeta?.provider ||
    (typeof input.model === 'object' && input.model && 'provider' in input.model
      ? String((input.model as { provider?: unknown }).provider ?? '')
      : '');
  const baseURL = input.modelMeta?.baseURL;

  const streamAbort = new AbortController();
  let abortReason: 'USER_ABORTED' | 'IDLE_TIMEOUT' | 'MAX_TIMEOUT' | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      abortReason = 'IDLE_TIMEOUT';
      streamAbort.abort(new Error('IDLE_TIMEOUT'));
    }, STREAM_IDLE_TIMEOUT_MS);
  };

  const onExternalAbort = () => {
    abortReason = 'USER_ABORTED';
    streamAbort.abort(new Error('USER_ABORTED'));
  };

  if (input.signal) {
    if (input.signal.aborted) {
      onExternalAbort();
    } else {
      input.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  resetIdleTimer();
  maxTimer = setTimeout(() => {
    abortReason = 'MAX_TIMEOUT';
    streamAbort.abort(new Error('MAX_TIMEOUT'));
  }, STREAM_MAX_TOTAL_TIMEOUT_MS);

  let reasoningText = '';
  let outputText = '';
  let finalUsage: Partial<LanguageModelUsage> | null = null;
  let latestRawUsage: unknown = undefined;
  let ttftMs: number | undefined = undefined;
  const imageParts = parseDataUrlToImageParts(input.images);
  const llmStartedAt = Date.now();
  recordAiTrace({
    category: 'llm',
    event: 'llm.start',
    status: 'start',
    provider,
    model: modelId,
    baseURL,
    summary: `发起模型调用 ${provider || 'default'}/${modelId || 'unknown'}${imageParts.length > 0 ? `（含 ${imageParts.length} 张图片）` : ''}`,
    detail: {
      promptChars: input.prompt.length,
      ...(imageParts.length > 0 ? { imageCount: imageParts.length } : {}),
    },
  });

  try {
    const modelInputPayload =
      imageParts.length > 0
        ? {
            messages: [
              {
                role: 'user' as const,
                content: [{ type: 'text' as const, text: input.prompt }, ...imageParts],
              },
            ],
          }
        : {
            prompt: input.prompt,
          };

    const streamRes =
      typeof streamText === 'function'
        ? streamText({
            model: input.model,
            ...modelInputPayload,
            includeRawChunks: true,
            abortSignal: streamAbort.signal,
          })
        : undefined;

    if (streamRes && streamRes.fullStream) {
      let sawNativeReasoning = false;
      let sawGeneratingStage = false;
      let sawReasoningStage = false;
      let inInlineThinkTag = false;
      let pendingReasoningDelta = '';
      let pendingTextDelta = '';
      let pendingPhase: 'reasoning' | 'generating' = 'generating';
      let lastDeltaEmitAt = 0;

      const flushDelta = (force = false) => {
        if (!pendingReasoningDelta && !pendingTextDelta) return;
        const now = Date.now();
        if (!force && now - lastDeltaEmitAt < DELTA_THROTTLE_MS) return;
        lastDeltaEmitAt = now;
        const liveTelemetry = buildTelemetrySnapshot({
          provider,
          modelId,
          baseURL,
          customPricing: input.customPricing,
          promptText: input.prompt,
          reasoningText,
          outputText,
          usage: finalUsage,
          rawUsage: latestRawUsage,
          durationMs: now - llmStartedAt,
          ttftMs,
        });
        const liveReplyMarkdown = input.extractLiveReply
          ? input.extractLiveReply(outputText)
          : '';
        input.onDelta?.({
          phase: pendingReasoningDelta && !pendingTextDelta ? 'reasoning' : pendingPhase,
          ...(pendingReasoningDelta ? { reasoningDelta: pendingReasoningDelta } : {}),
          ...(pendingTextDelta ? { textDelta: pendingTextDelta } : {}),
          ...(liveReplyMarkdown ? { liveReplyMarkdown } : {}),
          liveSectionHint:
            pendingReasoningDelta && !pendingTextDelta
              ? input.reasoningHint || '正在深度思考岗位匹配策略与经历重组结构…'
              : input.detectSectionHint(outputText),
          telemetry: liveTelemetry,
        });
        pendingReasoningDelta = '';
        pendingTextDelta = '';
      };

      const appendReasoning = (chunk: string) => {
        if (!chunk) return;
        if (ttftMs === undefined) ttftMs = Date.now() - llmStartedAt;
        if (!sawReasoningStage) {
          sawReasoningStage = true;
          input.onStage?.(
            'reasoning',
            input.reasoningHint || '模型正在深度推理与构思定制简历策略…',
            Date.now() - startedAt,
          );
        }
        reasoningText += chunk;
        pendingReasoningDelta += chunk;
        pendingPhase = 'reasoning';
        flushDelta(false);
      };

      const appendText = (chunk: string) => {
        if (!chunk) return;
        if (ttftMs === undefined) ttftMs = Date.now() - llmStartedAt;
        if (!sawGeneratingStage) {
          sawGeneratingStage = true;
          input.onStage?.(
            'generating',
            input.fallbackGeneratingMsg || '正在流式主笔生成响应内容…',
            Date.now() - startedAt,
          );
        }
        outputText += chunk;
        pendingTextDelta += chunk;
        pendingPhase = 'generating';
        flushDelta(false);
      };

      for await (const part of streamRes.fullStream) {
        resetIdleTimer();
        if (part.type === 'reasoning-delta') {
          sawNativeReasoning = true;
          appendReasoning(part.text);
        } else if (part.type === 'raw') {
          const rawObj = asObj(part.rawValue);
          if (rawObj?.usage) {
            latestRawUsage = rawObj.usage;
          }
          if (!sawNativeReasoning) {
            const rawReasoning = extractRawReasoningDelta(rawObj);
            if (rawReasoning) {
              appendReasoning(rawReasoning);
            }
          }
        } else if (part.type === 'text-delta') {
          let chunk = part.text;
          if (!inInlineThinkTag && outputText.length === 0 && chunk.trimStart().startsWith('<think>')) {
            inInlineThinkTag = true;
            chunk = chunk.replace(/^\s*<think>/i, '');
          }
          if (inInlineThinkTag) {
            const closeIdx = chunk.indexOf('</think>');
            if (closeIdx >= 0) {
              const thinkPart = chunk.slice(0, closeIdx);
              const restPart = chunk.slice(closeIdx + '</think>'.length);
              appendReasoning(thinkPart);
              inInlineThinkTag = false;
              if (restPart) appendText(restPart);
            } else {
              appendReasoning(chunk);
            }
          } else {
            appendText(chunk);
          }
        } else if (part.type === 'finish-step') {
          if (part.usage) finalUsage = part.usage;
        } else if (part.type === 'finish') {
          if (part.totalUsage) finalUsage = part.totalUsage;
        } else if (part.type === 'error') {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }

      flushDelta(true);
    } else {
      input.onStage?.(
        'generating',
        input.fallbackGeneratingMsg || '正在调用 AI 模型生成内容…',
        Date.now() - startedAt,
      );
      const aiRes = await generateText({
        model: input.model,
        ...modelInputPayload,
        abortSignal: streamAbort.signal,
      });
      outputText = aiRes.text;
      finalUsage = aiRes.usage;
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    recordAiTrace({
      category: 'llm',
      event: 'llm.error',
      status: 'error',
      provider,
      model: modelId,
      baseURL,
      durationMs: Date.now() - llmStartedAt,
      summary: `模型调用失败：${errMsg}`.slice(0, 180),
      detail: {
        abortReason,
        errorName: err instanceof Error ? err.name : 'Error',
        errorMessage: errMsg,
      },
    });
    if (abortReason === 'USER_ABORTED' || input.signal?.aborted) {
      throw Object.assign(new Error('已手动停止本次 AI 生成'), {
        status: 499,
        code: 'ABORTED_BY_USER',
      });
    }
    if (
      abortReason === 'IDLE_TIMEOUT' ||
      abortReason === 'MAX_TIMEOUT' ||
      (err instanceof Error &&
        (err.name === 'TimeoutError' || /aborted due to timeout|timed out/i.test(err.message)))
    ) {
      throw Object.assign(
        new Error(
          'AI 流式响应长时间无新输出，已自动保护中止。建议检查网络、切换更稳定的 API 中转站，或缩短自定义指令后重试。',
        ),
        { status: 504 },
      );
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (maxTimer) clearTimeout(maxTimer);
    input.signal?.removeEventListener('abort', onExternalAbort);
  }

  const telemetry = buildTelemetrySnapshot({
    provider,
    modelId,
    baseURL,
    customPricing: input.customPricing,
    promptText: input.prompt,
    reasoningText,
    outputText,
    usage: finalUsage,
    rawUsage: latestRawUsage,
    durationMs: Date.now() - llmStartedAt,
    ttftMs,
  });

  recordAiTrace({
    category: 'llm',
    event: 'llm.done',
    status: 'ok',
    provider,
    model: modelId,
    baseURL,
    durationMs: telemetry.durationMs,
    summary: `模型调用完成 ${modelId || 'unknown'}（${telemetry.durationMs}ms，输出 ${telemetry.outputTokens} tok）`,
    detail: {
      ttftMs,
      inputTokens: telemetry.inputTokens,
      outputTokens: telemetry.outputTokens,
      reasoningTokens: telemetry.reasoningTokens,
      tokensPerSecond: telemetry.tokensPerSecond,
      outputChars: outputText.length,
    },
  });

  return {
    outputText,
    reasoningText,
    telemetry,
    ...(reasoningText.trim() ? { thinkingSummary: reasoningText.trim().slice(0, 4000) } : {}),
  };
}
