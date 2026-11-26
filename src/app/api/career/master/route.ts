import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** The latest master résumé. */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await service.getMaster(userId));
  } catch (error) {
    return failure(error);
  }
}

/** Saves the master résumé as a new revision. Refuses, with the server's revision number, if the page was built on an older one. */
export async function PUT(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = await request.json();
    const row = await service.saveMaster(userId, {
      baseRevision: Number(body.baseRevision),
      facts: Array.isArray(body.facts) ? body.facts : [],
      note: String(body.note ?? ''),
      provisionalLatest: body.provisionalLatest === true,
    });
    return NextResponse.json(row);
  } catch (error) {
    return failure(error);
  }
}
