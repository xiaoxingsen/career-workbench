import { NextRequest, NextResponse } from 'next/server';
import { listDiscoveredJobs } from '@/lib/career/discovery';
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
