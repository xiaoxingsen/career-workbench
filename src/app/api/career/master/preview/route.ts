import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure, readImport } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Reads a file (or pasted text, or a structured résumé) and returns its paragraphs and warnings. Nothing is saved. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const preview = await service.readSource(await readImport(request));
    return NextResponse.json(preview);
  } catch (error) {
    return failure(error);
  }
}
