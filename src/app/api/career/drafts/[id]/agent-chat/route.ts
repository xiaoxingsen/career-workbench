import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { runResumeAgentTurn } from '@/lib/career/optimizer/resume-agent';
import type { CustomModelPricingOverride } from '@/lib/career/optimizer/telemetry';
import { extractRerankerConfigFromRequest } from '@/lib/career/optimizer/rag-reranker';
import { extractEmbeddingConfigFromRequest } from '@/lib/career/optimizer/vault-rag';
import { sanitizeImageAttachments } from '@/lib/career/optimizer/vision-support';
import type {
  AgentSkillDefinition,
  QuotedResumeTarget,
  ResumeAgentChatMode,
  ResumeAgentStreamEvent,
  SynthesisScaleId,
  SynthesisStrategyDefinition,
} from '@/lib/career/types';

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
      message?: unknown;
      attachments?: unknown;
      threadId?: unknown;
      chatMode?: unknown;
      skillId?: unknown;
      confirmProposedAction?: unknown;
      quotedTarget?: unknown;
      customSkills?: unknown;
      disabledSkillIds?: unknown;
      synthesisScaleId?: unknown;
      promptPackId?: unknown;
      customSynthesisStrategy?: unknown;
      customSynthesisStrategies?: unknown;
      pinnedMaterialIds?: unknown;
      expectedRevision?: unknown;
      allowLocalFallback?: unknown;
      stream?: unknown;
      customPricing?: unknown;
    };

    const userMessage = typeof body.message === 'string' ? body.message : '';
    const attachments = sanitizeImageAttachments(body.attachments);
    const threadId =
      typeof body.threadId === 'string' && body.threadId.trim() ? body.threadId.trim() : undefined;
    const chatMode: ResumeAgentChatMode = body.chatMode === 'qa_only' ? 'qa_only' : 'auto';
    const skillId =
      typeof body.skillId === 'string' && body.skillId.trim() ? body.skillId.trim() : undefined;
    const confirmProposedAction = body.confirmProposedAction === true;
    const quotedTarget =
      body.quotedTarget &&
      typeof body.quotedTarget === 'object' &&
      !Array.isArray(body.quotedTarget) &&
      typeof (body.quotedTarget as Record<string, unknown>).text === 'string'
        ? (body.quotedTarget as QuotedResumeTarget)
        : undefined;
    const customSkills = Array.isArray(body.customSkills)
      ? body.customSkills.filter(
          (x): x is AgentSkillDefinition =>
            Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).name === 'string'),
        )
      : undefined;
    const disabledSkillIds = Array.isArray(body.disabledSkillIds)
      ? body.disabledSkillIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    const embeddingConfig = extractEmbeddingConfigFromRequest(request);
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
    const customSynthesisStrategies = Array.isArray(body.customSynthesisStrategies)
      ? body.customSynthesisStrategies.filter(
          (x): x is SynthesisStrategyDefinition =>
            Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).id === 'string'),
        )
      : undefined;
    const pinnedMaterialIds = Array.isArray(body.pinnedMaterialIds)
      ? body.pinnedMaterialIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    const expectedRevision =
      typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined;
    const allowLocalFallback = body.allowLocalFallback === true;
    const customPricing = parseCustomPricing(body.customPricing);

    const config = extractAIConfig(request);
    const hasConfiguredModel = Boolean(config.apiKey || isLocalBaseURL(config.baseURL));
    const model = hasConfiguredModel ? getModel(config) : undefined;
    const modelMeta = hasConfiguredModel
      ? { provider: config.provider, modelId: config.model, baseURL: config.baseURL }
      : undefined;
    const rerankerConfig = extractRerankerConfigFromRequest(request, config);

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
              // stream closed
            }
          };

          try {
            const result = await runResumeAgentTurn({
              userId,
              draftId: id,
              userMessage,
              ...(attachments.length > 0 ? { attachments } : {}),
              ...(threadId ? { threadId } : {}),
              chatMode,
              skillId,
              confirmProposedAction,
              customSkills,
              disabledSkillIds,
              embeddingConfig,
              rerankerConfig,
              ...(quotedTarget ? { quotedTarget } : {}),
              synthesisScaleId,
              promptPackId,
              customSynthesisStrategy,
              customSynthesisStrategies,
              pinnedMaterialIds,
              expectedRevision,
              allowLocalFallback,
              model,
              modelMeta,
              customPricing,
              signal: abortController.signal,
              onEvent: (event: ResumeAgentStreamEvent) => {
                sendLine(event);
              },
            });

            sendLine({
              type: 'done',
              draft: result.draft,
              resume: result.resume,
              message: result.message,
              mutatedResume: result.mutatedResume,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            sendLine({ type: 'error', error: message || 'Agent 对话响应失败' });
          } finally {
            request.signal.removeEventListener('abort', onRequestAbort);
            try {
              controller.close();
            } catch {
              // already closed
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

    const result = await runResumeAgentTurn({
      userId,
      draftId: id,
      userMessage,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(threadId ? { threadId } : {}),
      chatMode,
      skillId,
      confirmProposedAction,
      customSkills,
      disabledSkillIds,
      embeddingConfig,
      rerankerConfig,
      ...(quotedTarget ? { quotedTarget } : {}),
      synthesisScaleId,
      promptPackId,
      customSynthesisStrategy,
      pinnedMaterialIds,
      expectedRevision,
      allowLocalFallback,
      model,
      modelMeta,
      customPricing,
      signal: request.signal,
    });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
