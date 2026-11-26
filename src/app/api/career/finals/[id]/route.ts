import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** One final as it was sent: content, job description of that moment, and where each sentence came from. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const final = await service.getFinal(userId, id);
    return final ? NextResponse.json(final) : NextResponse.json({ error: '定稿不存在' }, { status: 404 });
  } catch (error) {
    return failure(error);
  }
}
