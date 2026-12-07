import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import * as service from '@/lib/career/service';
import type { RewriteDepth } from '@/lib/career/types';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      section?: unknown;
      header?: unknown;
      bullets?: Array<{ text?: unknown; elaboratedPoints?: unknown; defenseTip?: unknown }>;
      rewriteDepth?: unknown;
      usedMaterials?: Array<{ id?: unknown; title?: unknown; positioning?: unknown; relPath?: unknown }>;
      target?: unknown;
      provisionalInMaster?: unknown;
      expectedRevision?: unknown;
    };

    const section = body.section === '工作经历' ? '工作经历' : '项目经历';
    const header = typeof body.header === 'string' ? body.header : '';
    const bullets = Array.isArray(body.bullets)
      ? body.bullets.map((b) => ({
          text: String(b?.text ?? ''),
          elaboratedPoints: Array.isArray(b?.elaboratedPoints) ? b.elaboratedPoints.map(String) : undefined,
          defenseTip: typeof b?.defenseTip === 'string' ? b.defenseTip : undefined,
        }))
      : [];
    const rewriteDepth: RewriteDepth =
      body.rewriteDepth === 'faithful' || body.rewriteDepth === 'elevate' ? body.rewriteDepth : 'enrich';
    const usedMaterials = Array.isArray(body.usedMaterials)
      ? body.usedMaterials
          .filter((m) => typeof m?.id === 'string' && m.id)
          .map((m) => ({
            id: String(m.id),
            title: String(m.title ?? ''),
            positioning: String(m.positioning ?? 'unassigned'),
            ...(typeof m.relPath === 'string' && m.relPath ? { relPath: m.relPath } : {}),
          }))
      : [];

    const res = await service.addExperienceToDraft(userId, id, {
      section,
      header,
      bullets,
      rewriteDepth,
      usedMaterials,
      target: body.target === 'master_and_draft' ? 'master_and_draft' : 'draft_only',
      provisionalInMaster: body.provisionalInMaster === true,
      expectedRevision: typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined,
    });

    return NextResponse.json(res, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
