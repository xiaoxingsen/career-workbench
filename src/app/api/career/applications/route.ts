import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { createApplication, listApplications, type ApplicationStatus } from '@/lib/career/applications';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await listApplications(userId));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    if (!jobId) {
      return NextResponse.json({ error: '请选择要加入投递台账的岗位' }, { status: 400 });
    }
    const created = await createApplication(userId, {
      jobId,
      finalId: typeof body.finalId === 'string' && body.finalId ? body.finalId : null,
      confirmAttachmentSent: body.confirmAttachmentSent === true,
      status: typeof body.status === 'string' ? (body.status as ApplicationStatus) : 'platform_resume',
      appliedAt: typeof body.appliedAt === 'string' ? body.appliedAt : undefined,
      notes: typeof body.notes === 'string' ? body.notes : '',
      debrief: body.debrief && typeof body.debrief === 'object' ? (body.debrief as Record<string, unknown>) : undefined,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
