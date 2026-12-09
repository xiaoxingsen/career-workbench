import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { updateDraftAgentPrefs } from '@/lib/career/service';
import type { SynthesisScaleId } from '@/lib/career/types';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      synthesisScaleId?: unknown;
      promptPackId?: unknown;
      pinnedMaterialIds?: unknown;
    };

    const synthesisScaleId: SynthesisScaleId | undefined =
      typeof body.synthesisScaleId === 'string' && body.synthesisScaleId.trim()
        ? (body.synthesisScaleId.trim() as SynthesisScaleId)
        : undefined;

    const promptPackId =
      typeof body.promptPackId === 'string' && body.promptPackId.trim()
        ? body.promptPackId.trim().slice(0, 64)
        : undefined;

    const pinnedMaterialIds = Array.isArray(body.pinnedMaterialIds)
      ? Array.from(
          new Set(
            body.pinnedMaterialIds
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim()),
          ),
        ).slice(0, 8)
      : undefined;

    const updatedDraft = await updateDraftAgentPrefs(userId, id, {
      ...(synthesisScaleId !== undefined ? { synthesisScaleId } : {}),
      ...(promptPackId !== undefined ? { promptPackId } : {}),
      ...(pinnedMaterialIds !== undefined ? { pinnedMaterialIds } : {}),
    });

    return NextResponse.json({
      draft: updatedDraft,
      agentSession: updatedDraft.overrides.agentSession,
    });
  } catch (error) {
    return failure(error);
  }
}
