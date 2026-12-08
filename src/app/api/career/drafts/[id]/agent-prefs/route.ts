import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { DEFAULT_SYNTHESIS_SCALE_ID } from '@/lib/career/optimizer/synthesis-presets';
import { getDraft, saveDraftAgentSessionOnly } from '@/lib/career/service';
import type { ResumeAgentSession, SynthesisScaleId } from '@/lib/career/types';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const current = await getDraft(userId, id);
    if (!current) {
      return NextResponse.json({ error: '草稿不存在' }, { status: 404 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      synthesisScaleId?: unknown;
      pinnedMaterialIds?: unknown;
    };

    const prev = current.overrides.agentSession;
    const synthesisScaleId: SynthesisScaleId =
      typeof body.synthesisScaleId === 'string' && body.synthesisScaleId.trim()
        ? body.synthesisScaleId.trim()
        : (prev?.synthesisScaleId ?? current.overrides.holisticPlan?.synthesisScaleId ?? DEFAULT_SYNTHESIS_SCALE_ID);

    const pinnedMaterialIds = Array.isArray(body.pinnedMaterialIds)
      ? Array.from(
          new Set(
            body.pinnedMaterialIds
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim()),
          ),
        ).slice(0, 8)
      : (prev?.pinnedMaterialIds ?? []);

    const nextSession: ResumeAgentSession = {
      synthesisScaleId,
      pinnedMaterialIds,
      ...(prev?.activeSnapshotId ? { activeSnapshotId: prev.activeSnapshotId } : {}),
      ...(prev?.rollingSummary ? { rollingSummary: prev.rollingSummary } : {}),
      ...(prev?.summarizedMessageCount !== undefined
        ? { summarizedMessageCount: prev.summarizedMessageCount }
        : {}),
      ...(prev?.workingMemory ? { workingMemory: prev.workingMemory } : {}),
      messages: prev?.messages ?? [],
      snapshots: prev?.snapshots ?? [],
      updatedAt: new Date().toISOString(),
    };

    const updatedDraft = await saveDraftAgentSessionOnly(userId, id, nextSession);
    return NextResponse.json({
      draft: updatedDraft,
      agentSession: updatedDraft.overrides.agentSession,
    });
  } catch (error) {
    return failure(error);
  }
}
