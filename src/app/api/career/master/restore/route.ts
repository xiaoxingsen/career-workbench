import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, transferFailure } from '@/lib/career/http';
import { restoreMaster } from '@/lib/career/transfer';

/**
 * Puts an exported master history back.
 *
 * The body is either the exchange file itself or `{ exchange, replace }`. A
 * machine that already has a master is refused with 409 unless the caller says
 * `replace: true`; the page asks the user before sending that.
 */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json()) as { exchange?: unknown; replace?: unknown };
    const exchange = body && typeof body === 'object' && 'exchange' in body ? body.exchange : body;
    const replace = body?.replace === true;
    const result = await restoreMaster(userId, exchange, { replace });
    return NextResponse.json({ ...result, message: `已恢复 ${result.revisions} 次修订，最后一份 ${result.facts} 段（可见 ${result.visible} 段）` });
  } catch (error) {
    return transferFailure(error);
  }
}
