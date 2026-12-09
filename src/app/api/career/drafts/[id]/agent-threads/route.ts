import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { updateDraftAgentThreads } from '@/lib/career/service';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      action?: unknown;
      threadId?: unknown;
      title?: unknown;
    };

    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const threadId = typeof body.threadId === 'string' ? body.threadId.trim() : '';
    const title = typeof body.title === 'string' ? body.title : '';

    let payload:
      | { type: 'create'; title?: string }
      | { type: 'switch'; threadId: string }
      | { type: 'rename'; threadId: string; title: string }
      | { type: 'delete'; threadId: string };

    if (action === 'create') {
      payload = { type: 'create', ...(title.trim() ? { title: title.trim() } : {}) };
    } else if (action === 'switch' && threadId) {
      payload = { type: 'switch', threadId };
    } else if (action === 'rename' && threadId && title.trim()) {
      payload = { type: 'rename', threadId, title: title.trim() };
    } else if (action === 'delete' && threadId) {
      payload = { type: 'delete', threadId };
    } else {
      return NextResponse.json({ error: '无效的对话管理参数' }, { status: 400 });
    }

    const updatedDraft = await updateDraftAgentThreads(userId, id, payload);
    return NextResponse.json({
      draft: updatedDraft,
      agentSession: updatedDraft.overrides.agentSession,
    });
  } catch (error) {
    return failure(error);
  }
}
