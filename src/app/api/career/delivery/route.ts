import { NextRequest, NextResponse } from 'next/server';
import {
  clearFinishedDeliveryTasks,
  enqueueDeliveryTasks,
  listDeliveryQueue,
  type DeliveryMode,
} from '@/lib/career/delivery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await listDeliveryQueue(userId));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const ids = Array.isArray(body.discoveredJobIds) ? body.discoveredJobIds.map(String) : [];
    const mode: DeliveryMode =
      body.mode === 'semi_auto' || body.mode === 'auto' ? body.mode : 'dry_run';
    return NextResponse.json(
      await enqueueDeliveryTasks(userId, {
        discoveredJobIds: ids,
        mode,
        forceRequeue: body.forceRequeue === true,
      }),
      { status: 201 },
    );
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const removed = await clearFinishedDeliveryTasks(userId);
    return NextResponse.json({ removed });
  } catch (error) {
    return failure(error);
  }
}
