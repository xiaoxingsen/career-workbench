import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { getNavigationSummary } from '@/lib/career/navigation';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await getNavigationSummary(userId));
  } catch (error) {
    return failure(error);
  }
}
