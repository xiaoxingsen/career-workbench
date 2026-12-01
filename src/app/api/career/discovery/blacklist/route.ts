import { NextRequest, NextResponse } from 'next/server';
import { addCompanyToBlacklist } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const company = String(body.company ?? '');
    return NextResponse.json(await addCompanyToBlacklist(userId, company));
  } catch (error) {
    return failure(error);
  }
}
