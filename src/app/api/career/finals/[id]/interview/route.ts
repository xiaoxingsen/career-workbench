import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Starts mock practice from a final; the interviewer reads the résumé as it was sent. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = await request.json();
    const interviewers = Array.isArray(body.interviewers) ? body.interviewers : [];
    return NextResponse.json(await service.startInterview(userId, id, interviewers), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
