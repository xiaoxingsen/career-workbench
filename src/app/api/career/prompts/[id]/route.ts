import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  deletePromptPack,
  resetBuiltinPromptPack,
  upsertPromptPack,
} from '@/lib/career/optimizer/prompts';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      name?: string;
      description?: string;
      directionKey?: string;
      stages?: Record<string, unknown>;
      writingGuard?: Record<string, unknown>;
      options?: Record<string, unknown>;
      isDefault?: boolean;
    };
    const updated = await upsertPromptPack(userId, { id, ...body });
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
    await deletePromptPack(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const reset = await resetBuiltinPromptPack(userId, id);
    return NextResponse.json(reset);
  } catch (error) {
    return failure(error);
  }
}
