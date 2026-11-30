import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Freezes the version as sent and writes its Word and PDF files. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { confirmProvisional?: boolean };
    return NextResponse.json(
      await service.finalizeDraft(userId, id, { confirmProvisional: body?.confirmProvisional === true }),
      { status: 201 },
    );
  } catch (error) {
    return failure(error);
  }
}
