import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  duplicateMatchLens,
  listMatchLenses,
  upsertMatchLens,
} from '@/lib/career/matching/lenses';
import type {
  MatchLensPreferenceOverrides,
  MatchLensWeights,
} from '@/lib/career/matching/types';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json({ lenses: await listMatchLenses(userId) });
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
      weights?: Partial<MatchLensWeights>;
      directionBoost?: string[];
      preferenceOverrides?: MatchLensPreferenceOverrides;
      isDefault?: boolean;
    };

    const lens =
      body.action === 'duplicate' && body.sourceId
        ? await duplicateMatchLens(userId, body.sourceId, body.name)
        : await upsertMatchLens(userId, {
            name: body.name,
            description: body.description,
            weights: body.weights,
            directionBoost: body.directionBoost,
            preferenceOverrides: body.preferenceOverrides,
            isDefault: body.isDefault,
          });
    return NextResponse.json({ lens, lenses: await listMatchLenses(userId) }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
