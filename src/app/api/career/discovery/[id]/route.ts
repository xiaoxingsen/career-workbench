import { NextRequest, NextResponse } from 'next/server';
import {
  deleteDiscoveredJob,
  updateDiscoveredJob,
  type DiscoveryJobStatus,
} from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(
      await updateDiscoveredJob(userId, id, {
        status: typeof body.status === 'string' ? (body.status as DiscoveryJobStatus) : undefined,
        greetingDraft: typeof body.greetingDraft === 'string' ? body.greetingDraft : undefined,
        jd: typeof body.jd === 'string' ? body.jd : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    await deleteDiscoveredJob(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
