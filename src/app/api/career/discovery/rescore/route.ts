import { NextRequest, NextResponse } from 'next/server';
import { rescoreDiscoveredJobs } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await rescoreDiscoveredJobs(userId));
  } catch (error) {
    return failure(error);
  }
}
