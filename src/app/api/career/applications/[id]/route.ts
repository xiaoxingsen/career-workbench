import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { deleteApplication, updateApplication, type ApplicationStatus } from '@/lib/career/applications';

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = await updateApplication(userId, id, {
      ...(body.finalId !== undefined ? { finalId: typeof body.finalId === 'string' && body.finalId ? body.finalId : null } : {}),
      ...(typeof body.confirmAttachmentSent === 'boolean' ? { confirmAttachmentSent: body.confirmAttachmentSent } : {}),
      ...(typeof body.status === 'string' ? { status: body.status as ApplicationStatus } : {}),
      ...(body.appliedAt !== undefined ? { appliedAt: typeof body.appliedAt === 'string' ? body.appliedAt : null } : {}),
      ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
      ...(body.debrief && typeof body.debrief === 'object' ? { debrief: body.debrief as Record<string, unknown> } : {}),
    });
    return NextResponse.json(updated);
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest, context: Context) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await context.params;
    await deleteApplication(userId, id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return failure(error);
  }
}
