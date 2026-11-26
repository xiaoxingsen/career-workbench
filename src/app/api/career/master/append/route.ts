import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Adds one paragraph the user typed to the master résumé, as a new revision. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = await request.json();
    return NextResponse.json(await service.appendParagraph(userId, {
      baseRevision: Number(body.baseRevision),
      section: String(body.section ?? ''),
      group: String(body.group ?? ''),
      text: String(body.text ?? ''),
      kind: body.kind === 'header' ? 'header' : 'bullet',
    }), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
