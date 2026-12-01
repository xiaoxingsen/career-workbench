import { NextRequest, NextResponse } from 'next/server';
import { preflightDeliveryTask, type DeliveryMode } from '@/lib/career/delivery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const modeOverride: DeliveryMode | undefined =
      body.mode === 'dry_run' || body.mode === 'semi_auto' || body.mode === 'auto'
        ? body.mode
        : undefined;
    return NextResponse.json(await preflightDeliveryTask(userId, id, { modeOverride }));
  } catch (error) {
    return failure(error);
  }
}
