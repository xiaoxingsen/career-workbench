import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  deleteMatchLens,
  listMatchLenses,
  resetBuiltinMatchLens,
  upsertMatchLens,
} from '@/lib/career/matching/lenses';
import type {
  MatchLensPreferenceOverrides,
  MatchLensWeights,
} from '@/lib/career/matching/types';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      name?: string;
      description?: string;
      weights?: Partial<MatchLensWeights>;
      directionBoost?: string[];
      preferenceOverrides?: MatchLensPreferenceOverrides;
      isDefault?: boolean;
    };

    const lens = await upsertMatchLens(userId, { id, ...body });
    return NextResponse.json({ lens, lenses: await listMatchLenses(userId) });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    await deleteMatchLens(userId, id);
    return NextResponse.json({ ok: true, lenses: await listMatchLenses(userId) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { action?: string };
    if (body.action && body.action !== 'reset') {
      return NextResponse.json({ error: '不支持的操作' }, { status: 400 });
    }
    const lens = await resetBuiltinMatchLens(userId, id);
    return NextResponse.json({ lens, lenses: await listMatchLenses(userId) });
  } catch (error) {
    return failure(error);
  }
}
