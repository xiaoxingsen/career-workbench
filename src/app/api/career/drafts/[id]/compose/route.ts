import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { composeTailoredResumeForDraft } from '@/lib/career/optimizer/holistic-composer';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      materialIds?: unknown;
      customInstruction?: unknown;
      expectedRevision?: unknown;
      allowLocalFallback?: unknown;
    };

    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;

    const materialIds = Array.isArray(body.materialIds)
      ? body.materialIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;

    const result = await composeTailoredResumeForDraft({
      userId,
      draftId: id,
      model,
      materialIds,
      customInstruction: typeof body.customInstruction === 'string' ? body.customInstruction : undefined,
      expectedRevision: typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined,
      allowLocalFallback: body.allowLocalFallback === true,
    });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
