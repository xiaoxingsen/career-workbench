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
    return NextResponse.json(
      await listDiscoveredJobs(userId, { platform, status, search, includeFiltered }),
    );
  } catch (error) {
    return failure(error);
  }
}
