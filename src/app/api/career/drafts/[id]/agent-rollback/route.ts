import { NextRequest, NextResponse } from 'next/server';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { rollbackDraftToAgentSnapshot } from '@/lib/career/service';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      snapshotId?: unknown;
      expectedRevision?: unknown;
    };

    const snapshotId = typeof body.snapshotId === 'string' ? body.snapshotId.trim() : '';
    if (!snapshotId) {
      return NextResponse.json({ error: '缺少 snapshotId 参数' }, { status: 400 });
    }
    const expectedRevision =
      typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined;

    const result = await rollbackDraftToAgentSnapshot({
      userId,
      draftId: id,
      snapshotId,
      expectedRevision,
    });

    const resume = await resumeRepository.findById(result.draft.resumeId);
    return NextResponse.json({
      draft: result.draft,
      resume: resume ? { ...resume, revision: result.draft.revision } : null,
      restoredSnapshot: result.restoredSnapshot,
    });
  } catch (error) {
    return failure(error);
  }
}
