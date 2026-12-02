import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, transferFailure } from '@/lib/career/http';
import { bundleFilename, exchangeFilename, exportBundle, exportMaster, getWorkbenchCounts, summarizeBundle } from '@/lib/career/transfer';

/**
 * Hands either the full career workbench bundle (v3, default), legacy master-only
 * backup (v1, `?scope=master`), or live category counts (`?summary=1`).
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    if (request.nextUrl.searchParams.get('summary') === '1') {
      return NextResponse.json(await getWorkbenchCounts(userId));
    }
    const scope = request.nextUrl.searchParams.get('scope') === 'master' ? 'master' : 'bundle';
    if (scope === 'master') {
      const exchange = await exportMaster(userId);
      return new NextResponse(JSON.stringify(exchange, null, 2), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exchangeFilename(exchange.exportedAt))}`,
          'cache-control': 'no-store',
        },
      });
    }
    const bundle = await exportBundle(userId);
    const counts = summarizeBundle(bundle);
    return new NextResponse(JSON.stringify(bundle, null, 2), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(bundleFilename(bundle.exportedAt))}`,
        'x-backup-summary': encodeURIComponent(JSON.stringify(counts)),
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return transferFailure(error);
  }
}
