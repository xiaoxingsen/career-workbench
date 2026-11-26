import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, transferFailure } from '@/lib/career/http';
import { exchangeFilename, exportMaster } from '@/lib/career/transfer';

/**
 * Hands the whole master history to the browser as one file, so the user can
 * back it up before a reinstall and put it back afterwards.
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const exchange = await exportMaster(userId);
    return new NextResponse(JSON.stringify(exchange, null, 2), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        // RFC 5987 so a Chinese filename survives the download.
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exchangeFilename(exchange.exportedAt))}`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return transferFailure(error);
  }
}
