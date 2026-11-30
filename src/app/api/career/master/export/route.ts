import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, transferFailure } from '@/lib/career/http';
import { bundleFilename, exchangeFilename, exportBundle, exportMaster } from '@/lib/career/transfer';

/**
 * Hands either the full career workbench bundle (v2, default) or legacy master-only
 * backup (v1, `?scope=master`) to the browser as a portable JSON file.
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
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
    return new NextResponse(JSON.stringify(bundle, null, 2), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(bundleFilename(bundle.exportedAt))}`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return transferFailure(error);
  }
}
