import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import * as service from '@/lib/career/service';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      phase?: 'prepare' | 'run' | 'answer';
      requirementId?: string;
      promptPackId?: string;
      directionId?: string;
      manualFactIds?: string[];
      manualMaterialIds?: string[];
      rewriteDepth?: 'faithful' | 'enrich' | 'elevate';
      deepReview?: boolean;
      targetFactId?: string;
      clarificationGroup?: string;
      clarificationQuestion?: string;
      clarificationAnswer?: string;
      clarificationScope?: 'draft_only' | 'saved_to_master';
    };

    if (!body.requirementId) {
      return NextResponse.json({ error: '缺少 requirementId' }, { status: 400 });
    }

    const phase = body.phase === 'run' || body.phase === 'answer' ? body.phase : 'prepare';
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;

    const result = await service.investigateDraftRequirement(
      userId,
      id,
      {
        phase,
        requirementId: body.requirementId,
        promptPackId: body.promptPackId,
        directionId: body.directionId,
        manualFactIds: Array.isArray(body.manualFactIds) ? body.manualFactIds : undefined,
        manualMaterialIds: Array.isArray(body.manualMaterialIds) ? body.manualMaterialIds : undefined,
        rewriteDepth:
          body.rewriteDepth === 'enrich' || body.rewriteDepth === 'elevate' ? body.rewriteDepth : undefined,
        deepReview: typeof body.deepReview === 'boolean' ? body.deepReview : undefined,
        targetFactId: body.targetFactId,
        clarificationGroup: body.clarificationGroup,
        clarificationQuestion: body.clarificationQuestion,
        clarificationAnswer: body.clarificationAnswer,
        clarificationScope: body.clarificationScope,
      },
      model,
    );

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
