import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await service.listJobs(userId));
  } catch (error) {
    return failure(error);
  }
}

/** Company, title, JD and an optional link. The JD is cut into its sentences right away; nothing here needs the network. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = await request.json();
    return NextResponse.json(await service.createJob(userId, {
      company: String(body.company ?? ''),
      title: String(body.title ?? ''),
      jd: String(body.jd ?? ''),
      link: typeof body.link === 'string' ? body.link : '',
    }), { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
