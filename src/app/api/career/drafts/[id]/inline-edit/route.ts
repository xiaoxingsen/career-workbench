import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { runInlineResumeEdit } from '@/lib/career/optimizer/inline-editor';
import type { CustomModelPricingOverride } from '@/lib/career/optimizer/telemetry';
import type { InlineEditActionDefinition, QuotedResumeTarget } from '@/lib/career/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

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
      target?: unknown;
      actionId?: unknown;
      customAction?: unknown;
      customInstruction?: unknown;
      promptPackId?: unknown;
      allowLocalFallback?: unknown;
      customPricing?: unknown;
    };

    if (!body.target || typeof body.target !== 'object' || Array.isArray(body.target)) {
      return NextResponse.json({ error: '缺少选中精修目标 target' }, { status: 400 });
    }
    const target = body.target as QuotedResumeTarget;
    const actionId =
      typeof body.actionId === 'string' && body.actionId.trim() ? body.actionId.trim() : 'concise';
    const customAction =
      body.customAction &&
      typeof body.customAction === 'object' &&
      !Array.isArray(body.customAction) &&
      typeof (body.customAction as Record<string, unknown>).instruction === 'string'
        ? (body.customAction as InlineEditActionDefinition)
        : undefined;
    const customInstruction =
      typeof body.customInstruction === 'string' ? body.customInstruction.trim() : undefined;
    const promptPackId =
      typeof body.promptPackId === 'string' && body.promptPackId.trim()
        ? body.promptPackId.trim()
        : undefined;

    const config = extractAIConfig(request);
    const hasConfiguredModel = Boolean(config.apiKey || isLocalBaseURL(config.baseURL));
    const model = hasConfiguredModel ? getModel(config) : undefined;
    const modelMeta = hasConfiguredModel
      ? { provider: config.provider, modelId: config.model, baseURL: config.baseURL }
      : undefined;

    const result = await runInlineResumeEdit({
      userId,
      draftId: id,
      target,
      actionId,
      customAction,
      customInstruction,
      promptPackId,
      model,
      modelMeta,
      customPricing: parseCustomPricing(body.customPricing),
      allowLocalFallback: body.allowLocalFallback === true || !hasConfiguredModel,
    });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
