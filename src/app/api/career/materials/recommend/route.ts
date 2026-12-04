import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { recommendMaterialsForTarget } from '@/lib/career/materials';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const sp = request.nextUrl.searchParams;
    const data = await recommendMaterialsForTarget(userId, {
      directionId: sp.get('directionId') ?? undefined,
      jobId: sp.get('jobId') ?? undefined,
      discoveredJobId: sp.get('discoveredJobId') ?? undefined,
      limit: sp.get('limit') ? Number(sp.get('limit')) : undefined,
    });
    return NextResponse.json(data);
  } catch (error) {
    return failure(error);
  }
}
