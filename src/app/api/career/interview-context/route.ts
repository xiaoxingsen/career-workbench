import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { resolveInterviewJobContext, syncInterviewDebriefToWorkbench } from '@/lib/career/interview-sync';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const sessionId = request.nextUrl.searchParams.get('sessionId') ?? '';
    if (!sessionId) return NextResponse.json({ linked: false });
    return NextResponse.json(await resolveInterviewJobContext(userId, sessionId));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      sessionId?: unknown;
      weakPoints?: unknown;
      missingSkills?: unknown;
      reflections?: unknown;
    };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) {
      return NextResponse.json({ error: '缺少面试会话 ID' }, { status: 400 });
    }
    const res = await syncInterviewDebriefToWorkbench(userId, {
      sessionId,
      weakPoints: Array.isArray(body.weakPoints) ? body.weakPoints.map(String) : [],
      missingSkills: Array.isArray(body.missingSkills) ? body.missingSkills.map(String) : [],
      reflections: typeof body.reflections === 'string' ? body.reflections : '',
    });
    return NextResponse.json(res);
  } catch (error) {
    return failure(error);
  }
}
