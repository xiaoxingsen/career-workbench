import { NextRequest, NextResponse } from 'next/server';
import {
  deleteDeliveryTask,
  updateDeliveryTask,
  type DeliveryMode,
  type DeliveryTaskStatus,
} from '@/lib/career/delivery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(
      await updateDeliveryTask(userId, id, {
        greeting: typeof body.greeting === 'string' ? body.greeting : undefined,
        mode:
          body.mode === 'dry_run' || body.mode === 'semi_auto' || body.mode === 'auto'
            ? (body.mode as DeliveryMode)
            : undefined,
        status: typeof body.status === 'string' ? (body.status as DeliveryTaskStatus) : undefined,
        finalId: body.finalId === null || typeof body.finalId === 'string' ? body.finalId : undefined,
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
    await deleteDeliveryTask(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
