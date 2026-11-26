import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Looks the company up. Returns the research status on the job; never fails the request on a network error. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    return NextResponse.json(await service.researchJob(userId, id, typeof body.officialLink === 'string' ? body.officialLink : undefined));
  } catch (error) {
    return failure(error);
  }
}
