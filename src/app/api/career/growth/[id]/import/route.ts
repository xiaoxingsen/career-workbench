import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { importLearnedSkill } from '@/lib/career/growth';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await importLearnedSkill(userId, id, {
      skillName: typeof body.skillName === 'string' ? body.skillName : undefined,
      text: String(body.text ?? ''),
      delivery:
        body.delivery === 'prototype' || body.delivery === 'pilot' || body.delivery === 'live'
          ? body.delivery
          : undefined,
      section: typeof body.section === 'string' ? body.section : undefined,
      group: typeof body.group === 'string' ? body.group : undefined,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
