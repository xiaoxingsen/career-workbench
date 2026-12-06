import { NextRequest, NextResponse } from 'next/server';
import { promoteDiscoveredJobToJob } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      ids?: unknown;
      createDraft?: unknown;
    };
    const rawIds = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const ids = Array.from(new Set(rawIds.map((s) => s.trim()).filter(Boolean))).slice(0, 10);
    if (ids.length === 0) {
      return NextResponse.json({ error: '请先选择至少一个岗位' }, { status: 400 });
    }

    const createDraft = body.createDraft !== false;
    const results: Array<{ id: string; jobId?: string; draftId?: string | null; error?: string }> = [];
    let promoted = 0;
    let drafted = 0;

    for (const id of ids) {
      try {
        const res = await promoteDiscoveredJobToJob(userId, id, { createDraft });
        promoted += 1;
        if (res.draftId) drafted += 1;
        results.push({ id, jobId: res.jobId, draftId: res.draftId });
      } catch (err) {
        results.push({
          id,
          error: err instanceof Error ? err.message : '转入失败',
        });
      }
    }

    return NextResponse.json({ promoted, drafted, results });
  } catch (error) {
    return failure(error);
  }
}
