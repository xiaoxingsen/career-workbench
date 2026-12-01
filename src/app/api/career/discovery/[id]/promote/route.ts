import { NextRequest, NextResponse } from 'next/server';
import { promoteDiscoveredJobToJob } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(
      await promoteDiscoveredJobToJob(userId, id, {
        createDraft: body.createDraft !== false,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
