import { NextRequest, NextResponse } from 'next/server';
import {
  deleteDiscoveredJob,
  updateDiscoveredJob,
  type DiscoveryJobStatus,
} from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import type { Requirement } from '@/lib/career/types';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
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
    return NextResponse.json(
      await updateDiscoveredJob(userId, id, {
        status: typeof body.status === 'string' ? (body.status as DiscoveryJobStatus) : undefined,
        greetingDraft: typeof body.greetingDraft === 'string' ? body.greetingDraft : undefined,
        jd: typeof body.jd === 'string' ? body.jd : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
        salary: typeof body.salary === 'string' ? body.salary : undefined,
        city: typeof body.city === 'string' ? body.city : undefined,
        experience: typeof body.experience === 'string' ? body.experience : undefined,
        education: typeof body.education === 'string' ? body.education : undefined,
        company: typeof body.company === 'string' ? body.company : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
        requirements: rawReqs,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    await deleteDiscoveredJob(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
