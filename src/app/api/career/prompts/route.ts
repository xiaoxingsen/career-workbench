import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  duplicatePromptPack,
  importPromptPacks,
  listPromptPacks,
  upsertPromptPack,
} from '@/lib/career/optimizer/prompts';
import { DEFAULT_STAGE_PROMPTS } from '@/lib/career/optimizer/pm-rubric';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const items = await listPromptPacks(userId);
    return NextResponse.json({
      items,
      defaultStages: DEFAULT_STAGE_PROMPTS,
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'create' | 'duplicate';
      sourceId?: string;
      name?: string;
      description?: string;
      directionKey?: string;
      stages?: Record<string, unknown>;
      writingGuard?: Record<string, unknown>;
      options?: Record<string, unknown>;
      isDefault?: boolean;
    };

    if (body.action === 'duplicate' && body.sourceId) {
      const created = await duplicatePromptPack(userId, body.sourceId, body.name);
      return NextResponse.json(created, { status: 201 });
    }

    const created = await upsertPromptPack(userId, {
      name: body.name,
      description: body.description,
      directionKey: body.directionKey,
      stages: body.stages,
      writingGuard: body.writingGuard,
      options: body.options,
      isDefault: body.isDefault,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as { items?: unknown };
    const result = await importPromptPacks(userId, body.items ?? body);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
