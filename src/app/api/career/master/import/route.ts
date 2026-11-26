import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure, readImport } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Adds a source to the master résumé after the user has seen the preview. Equal paragraphs merge their sources. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await service.importIntoMaster(userId, await readImport(request)), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
