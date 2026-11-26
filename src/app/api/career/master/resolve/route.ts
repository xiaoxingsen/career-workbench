import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** The user settles one conflict: the wording they confirmed is used from now on. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = await request.json();
    return NextResponse.json(await service.resolveConflict(userId, {
      conflictId: String(body.conflictId ?? ''),
      factIds: Array.isArray(body.factIds) ? body.factIds.map(String) : [],
    }), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
