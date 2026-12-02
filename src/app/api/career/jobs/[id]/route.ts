import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import * as service from '@/lib/career/service';
import type { Requirement } from '@/lib/career/types';

type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: Context) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await context.params;
    const job = await service.getJob(userId, id);
    if (!job) return NextResponse.json({ error: '岗位不存在' }, { status: 404 });
    return NextResponse.json(job);
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const rawReqs = Array.isArray(body.requirements)
      ? (body.requirements as Array<Record<string, unknown>>).map((r) => ({
          id: String(r.id ?? ''),
          kind: (r.kind === '硬性要求' || r.kind === '加分项' ? r.kind : '职责') as Requirement['kind'],
          text: String(r.text ?? ''),
          concepts: Array.isArray(r.concepts) ? r.concepts.map(String) : [],
          manualKind: Boolean(r.manualKind),
        }))
      : undefined;
    const updated = await service.updateJob(userId, id, {
      ...(typeof body.company === 'string' ? { company: body.company } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.jd === 'string' ? { jd: body.jd } : {}),
      ...(typeof body.link === 'string' ? { link: body.link } : {}),
      ...(rawReqs ? { requirements: rawReqs } : {}),
    });
    return NextResponse.json(updated);
  } catch (error) {
    return failure(error);
  }
}
