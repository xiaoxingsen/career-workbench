import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  applyRolePackDirections,
  autoDeriveDirectionsFromMaster,
  listTargetDirections,
  upsertTargetDirection,
} from '@/lib/career/materials';
import type { RolePackKey } from '@/lib/career/materials-types';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json({ directions: await listTargetDirections(userId) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.action === 'apply_role_pack') {
      const rolePackKey = (typeof body.rolePackKey === 'string' ? body.rolePackKey : 'pm') as RolePackKey;
      const result = await applyRolePackDirections(userId, rolePackKey, {
        disableOthers: typeof body.disableOthers === 'boolean' ? body.disableOthers : true,
      });
      return NextResponse.json(result);
    }

    if (body.action === 'auto_derive') {
      const result = await autoDeriveDirectionsFromMaster(userId);
      return NextResponse.json(result);
    }

    const saved = await upsertTargetDirection(userId, {
      id: typeof body.id === 'string' ? body.id : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      confirmed: typeof body.confirmed === 'boolean' ? body.confirmed : undefined,
      focusKeywords: Array.isArray(body.focusKeywords) ? body.focusKeywords.map(String) : undefined,
      prioritySkills: Array.isArray(body.prioritySkills) ? body.prioritySkills.map(String) : undefined,
      pitchHint: typeof body.pitchHint === 'string' ? body.pitchHint : undefined,
      sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : undefined,
    });
    return NextResponse.json(saved, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
