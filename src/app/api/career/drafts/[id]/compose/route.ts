import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  composeTailoredResumeForDraft,
  type HolisticComposeProgressEvent,
} from '@/lib/career/optimizer/holistic-composer';
import type { CustomModelPricingOverride } from '@/lib/career/optimizer/telemetry';
import { extractRerankerConfigFromRequest } from '@/lib/career/optimizer/rag-reranker';
import { extractEmbeddingConfigFromRequest } from '@/lib/career/optimizer/vault-rag';
import type { SynthesisScaleId, SynthesisStrategyDefinition } from '@/lib/career/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function parseCustomPricing(raw: unknown): Partial<CustomModelPricingOverride> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const inputPer1MCny = Number(obj.inputPer1MCny);
  const cacheHitInputPer1MCny = Number(obj.cacheHitInputPer1MCny);
  const outputPer1MCny = Number(obj.outputPer1MCny);
  if (!Number.isFinite(inputPer1MCny) || inputPer1MCny < 0) return undefined;
  if (!Number.isFinite(outputPer1MCny) || outputPer1MCny < 0) return undefined;
  return {
    inputPer1MCny,
    cacheHitInputPer1MCny:
      Number.isFinite(cacheHitInputPer1MCny) && cacheHitInputPer1MCny >= 0
        ? cacheHitInputPer1MCny
        : Number((inputPer1MCny * 0.25).toFixed(4)),
    outputPer1MCny,
  };
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      materialIds?: unknown;
      pinnedMaterialIds?: unknown;
      synthesisScaleId?: unknown;
      promptPackId?: unknown;
      customSynthesisStrategy?: unknown;
      customInstruction?: unknown;
      expectedRevision?: unknown;
      allowLocalFallback?: unknown;
      stream?: unknown;
      customPricing?: unknown;
    };

    const config = extractAIConfig(request);
    const hasConfiguredModel = Boolean(config.apiKey || isLocalBaseURL(config.baseURL));
    const model = hasConfiguredModel ? getModel(config) : undefined;

    const materialIds = Array.isArray(body.materialIds)
      ? body.materialIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    const pinnedMaterialIds = Array.isArray(body.pinnedMaterialIds)
      ? body.pinnedMaterialIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    const synthesisScaleId =
      typeof body.synthesisScaleId === 'string' && body.synthesisScaleId.trim()
        ? (body.synthesisScaleId.trim() as SynthesisScaleId)
        : undefined;
    const promptPackId =
      typeof body.promptPackId === 'string' && body.promptPackId.trim()
        ? body.promptPackId.trim()
        : undefined;
    const customSynthesisStrategy =
      body.customSynthesisStrategy &&
      typeof body.customSynthesisStrategy === 'object' &&
      !Array.isArray(body.customSynthesisStrategy) &&
      typeof (body.customSynthesisStrategy as Record<string, unknown>).workPolicyPrompt === 'string'
        ? (body.customSynthesisStrategy as SynthesisStrategyDefinition)
        : undefined;
    const customInstruction =
      typeof body.customInstruction === 'string' ? body.customInstruction : undefined;
    const expectedRevision =
      typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined;
    const allowLocalFallback = body.allowLocalFallback === true;
    const customPricing = parseCustomPricing(body.customPricing);
    const embeddingConfig = extractEmbeddingConfigFromRequest(request);
    const rerankerConfig = extractRerankerConfigFromRequest(request, config);
    const modelMeta = hasConfiguredModel
      ? { provider: config.provider, modelId: config.model, baseURL: config.baseURL }
      : undefined;

    if (body.stream === true) {
      const encoder = new TextEncoder();
      const abortController = new AbortController();
      const onRequestAbort = () => abortController.abort(new Error('USER_ABORTED'));
      if (request.signal.aborted) {
        onRequestAbort();
      } else {
        request.signal.addEventListener('abort', onRequestAbort, { once: true });
      }

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const sendLine = (payload: unknown) => {
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
            } catch {
              // stream already closed
            }
          };

          try {
            const result = await composeTailoredResumeForDraft({
              userId,
              draftId: id,
              model,
              modelMeta,
              materialIds,
              pinnedMaterialIds,
              synthesisScaleId,
              promptPackId,
              customSynthesisStrategy,
              embeddingConfig,
              rerankerConfig,
              customInstruction,
              expectedRevision,
              allowLocalFallback,
              customPricing,
              signal: abortController.signal,
              onProgress: (event: HolisticComposeProgressEvent) => {
                sendLine(event);
              },
            });

            sendLine({
              type: 'done',
              draft: result.draft,
              holisticPlan: result.holisticPlan,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            sendLine({ type: 'error', error: message || 'AI 定制生成失败' });
          } finally {
            request.signal.removeEventListener('abort', onRequestAbort);
            try {
              controller.close();
            } catch {
              // ignore close if already closed
            }
          }
        },
        cancel() {
          abortController.abort(new Error('USER_ABORTED'));
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    const result = await composeTailoredResumeForDraft({
      userId,
      draftId: id,
      model,
      modelMeta,
      materialIds,
      pinnedMaterialIds,
      synthesisScaleId,
      promptPackId,
      customSynthesisStrategy,
      embeddingConfig,
      rerankerConfig,
      customInstruction,
      expectedRevision,
      allowLocalFallback,
      customPricing,
      signal: request.signal,
    });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
