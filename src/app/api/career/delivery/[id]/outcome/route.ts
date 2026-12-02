import { NextRequest, NextResponse } from 'next/server';
import {
  recordDeliveryOutcome,
  type DeliveryMode,
  type DeliveryTaskStatus,
} from '@/lib/career/delivery';
import type { DiscoveredApplyStage } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const status = (typeof body.status === 'string' ? body.status : 'failed') as DeliveryTaskStatus;
    const mode: DeliveryMode | undefined =
      body.mode === 'dry_run' || body.mode === 'semi_auto' || body.mode === 'auto'
        ? body.mode
        : undefined;
    const deliveryAction: DiscoveredApplyStage | undefined =
      body.deliveryAction === 'greeted' ||
      body.deliveryAction === 'platform_resume' ||
      body.deliveryAction === 'attachment_sent'
        ? body.deliveryAction
        : undefined;
    return NextResponse.json(
      await recordDeliveryOutcome(userId, id, {
        status,
        resultMessage: String(body.resultMessage ?? ''),
        faultCode: typeof body.faultCode === 'string' ? body.faultCode : undefined,
        mode,
        deliveryAction,
        confirmedFinalId: typeof body.confirmedFinalId === 'string' ? body.confirmedFinalId : undefined,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
