import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const draft = await service.getDraft(userId, id);
    return draft ? NextResponse.json(draft) : NextResponse.json({ error: '稿件不存在' }, { status: 404 });
  } catch (error) {
    return failure(error);
  }
}

/** Keeps, takes out, restores, rewords or reorders paragraphs, then fits the page again. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = await request.json();
    // The revision, not a timestamp: it is an integer the server owns, so two
    // saves inside the same second still compare unequal.
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined;
    if (body.syncLatestMaster === true) {
      const updated = await service.syncDraftWithLatestMaster(userId, id, expectedRevision);
      return NextResponse.json(updated);
    }
    if (typeof body.template === 'string' && body.template.trim()) {
      const updated = await service.updateDraftTemplate(userId, id, body.template.trim(), expectedRevision);
      return NextResponse.json(updated);
    }
    const list = (key: string) => (Array.isArray(body[key]) ? body[key].map(String) : undefined);
    return NextResponse.json(await service.reviseDraft(userId, id, {
      pinned: list('pinned'),
      removed: list('removed'),
      order: list('order'),
      restore: list('restore'),
      unremoved: list('unremoved'),
      exportSections: list('exportSections'),
      edits: body.edits && typeof body.edits === 'object' ? body.edits : undefined,
      added: Array.isArray(body.added) ? body.added : undefined,
    }, expectedRevision));
  } catch (error) {
    return failure(error);
  }
}
