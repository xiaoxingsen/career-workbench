import { NextRequest, NextResponse } from 'next/server';
import { getMasterResumePreview } from '@/lib/career/service';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const template = request.nextUrl.searchParams.get('template') ?? undefined;
    return NextResponse.json(await getMasterResumePreview(userId, template));
  } catch (error) {
    return failure(error);
  }
}
