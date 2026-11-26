import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Every version, newest first, with its company and job title. */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const jobId = request.nextUrl.searchParams.get('jobId') ?? undefined;
    return NextResponse.json(await service.listDrafts(userId, jobId));
  } catch (error) {
    return failure(error);
  }
}
