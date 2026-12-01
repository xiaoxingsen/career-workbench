import { NextRequest, NextResponse } from 'next/server';
import { getDiscoverySettings, saveDiscoverySettings } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await getDiscoverySettings(userId));
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(
      await saveDiscoverySettings(userId, {
        platforms: Array.isArray(body.platforms) ? (body.platforms as never) : undefined,
        companyBlacklist: Array.isArray(body.companyBlacklist) ? body.companyBlacklist.map(String) : undefined,
        keywordBlacklist: Array.isArray(body.keywordBlacklist) ? body.keywordBlacklist.map(String) : undefined,
        excludeHeadhunter: typeof body.excludeHeadhunter === 'boolean' ? body.excludeHeadhunter : undefined,
        excludeInactiveHr: typeof body.excludeInactiveHr === 'boolean' ? body.excludeInactiveHr : undefined,
        interviewMode:
          body.interviewMode === 'any' || body.interviewMode === 'online' || body.interviewMode === 'onsite'
            ? body.interviewMode
            : undefined,
        minSalaryK: typeof body.minSalaryK === 'number' ? body.minSalaryK : undefined,
        customGreetingPrompt:
          typeof body.customGreetingPrompt === 'string' ? body.customGreetingPrompt : undefined,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
