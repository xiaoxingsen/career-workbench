import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import { normalizeInterviewerConfig } from '@/lib/interview/interviewers';
import * as service from '@/lib/career/service';

/** Starts mock practice from a final; the interviewer reads the résumé as it was sent. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = await request.json();
    const locale = body.locale === 'en' ? 'en' : 'zh';
    // Full configs are passed through; partial ones (the two-field shape the
    // draft editor used to send) are completed from the preset instead of being
    // stored incomplete and blowing up the first chat call.
    const interviewers = (Array.isArray(body.interviewers) ? body.interviewers : [])
      .map((raw: unknown) => normalizeInterviewerConfig(raw, locale))
      .filter((config: ReturnType<typeof normalizeInterviewerConfig>) => config !== null);
    const focusBullet =
      body.focusBullet && typeof body.focusBullet.text === 'string' && body.focusBullet.text.trim()
        ? {
            section: typeof body.focusBullet.section === 'string' ? body.focusBullet.section : undefined,
            group: typeof body.focusBullet.group === 'string' ? body.focusBullet.group : undefined,
            text: body.focusBullet.text.trim(),
          }
        : undefined;
    const focusStretch = body.focusStretch !== false;
    return NextResponse.json(await service.startInterview(userId, id, interviewers, focusBullet, { focusStretch }), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
