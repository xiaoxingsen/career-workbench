import { NextRequest, NextResponse } from 'next/server';
import {
  batchUpdateDiscoveredJobsStatus,
  listDiscoveredJobs,
  type DiscoveryJobStatus,
} from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const sp = request.nextUrl.searchParams;
    const platform = sp.get('platform') ?? undefined;
    const status = sp.get('status') ?? undefined;
    const search = sp.get('search') ?? undefined;
    const includeFiltered = sp.get('includeFiltered') !== '0' && sp.get('includeFiltered') !== 'false';
    const lensId = sp.get('lensId') ?? undefined;
    const directionKey = sp.get('directionKey') ?? undefined;
    const quadrant = sp.get('quadrant') ?? undefined;
    const tier = sp.get('tier') ?? undefined;
    return NextResponse.json(
      await listDiscoveredJobs(userId, {
        platform,
        status,
        search,
        includeFiltered,
        lensId,
        directionKey,
        quadrant,
        tier,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      ids?: unknown;
      status?: unknown;
    };
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const status = typeof body.status === 'string' ? (body.status as DiscoveryJobStatus) : null;
    if (!status) {
      return NextResponse.json({ error: '缺少目标状态 status' }, { status: 400 });
    }
    return NextResponse.json(await batchUpdateDiscoveredJobsStatus(userId, ids, status));
  } catch (error) {
    return failure(error);
  }
}
