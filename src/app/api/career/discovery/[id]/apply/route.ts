import { NextRequest, NextResponse } from 'next/server';
import { markDiscoveredJobApplied, type DiscoveredApplyStage } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const stage: DiscoveredApplyStage | undefined =
      body.stage === 'greeted' || body.stage === 'platform_resume' || body.stage === 'attachment_sent'
        ? body.stage
        : undefined;
    return NextResponse.json(
      await markDiscoveredJobApplied(userId, id, {
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        finalId: typeof body.finalId === 'string' ? body.finalId : undefined,
        stage,
        confirmAttachmentSent: body.confirmAttachmentSent === true,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
