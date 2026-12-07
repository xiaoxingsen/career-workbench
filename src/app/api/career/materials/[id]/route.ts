import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  deleteReferenceMaterial,
  getReferenceMaterialById,
  updateReferenceMaterial,
  type MaterialPositioning,
  type MaterialStatus,
} from '@/lib/career/materials';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const item = await getReferenceMaterialById(userId, id);
    if (!item) return NextResponse.json({ error: '找不到该参考素材' }, { status: 404 });
    return NextResponse.json(item);
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = await updateReferenceMaterial(userId, id, {
      status: typeof body.status === 'string' ? (body.status as MaterialStatus) : undefined,
      learningNotes: typeof body.learningNotes === 'string' ? body.learningNotes : undefined,
      positioning: typeof body.positioning === 'string' ? (body.positioning as MaterialPositioning) : undefined,
      pmTracks: Array.isArray(body.pmTracks) ? body.pmTracks.map(String) : undefined,
      linkedGroups: Array.isArray(body.linkedGroups) ? body.linkedGroups.map(String) : undefined,
      linkedFactIds: Array.isArray(body.linkedFactIds) ? body.linkedFactIds.map(String) : undefined,
    });
    return NextResponse.json(updated);
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    await deleteReferenceMaterial(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
