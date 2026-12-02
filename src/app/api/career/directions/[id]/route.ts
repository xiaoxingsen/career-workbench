import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { deleteTargetDirection, upsertTargetDirection } from '@/lib/career/materials';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const saved = await upsertTargetDirection(userId, {
      id,
      name: typeof body.name === 'string' ? body.name : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      confirmed: typeof body.confirmed === 'boolean' ? body.confirmed : undefined,
      focusKeywords: Array.isArray(body.focusKeywords) ? body.focusKeywords.map(String) : undefined,
      prioritySkills: Array.isArray(body.prioritySkills) ? body.prioritySkills.map(String) : undefined,
      pitchHint: typeof body.pitchHint === 'string' ? body.pitchHint : undefined,
      sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : undefined,
    });
    return NextResponse.json(saved);
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    await deleteTargetDirection(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
