import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, transferFailure } from '@/lib/career/http';
import { restoreBundle } from '@/lib/career/transfer';

/**
 * Puts an exported master history (v1) or unified career workbench bundle (v2) back.
 *
 * Accepts `{ exchange, replace, scope?: 'master' | 'all' }` or a raw exchange JSON.
 */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json()) as { exchange?: unknown; replace?: unknown; scope?: unknown };
    const exchange = body && typeof body === 'object' && 'exchange' in body ? body.exchange : body;
    const replace = body?.replace === true;
    const scope = body?.scope === 'master' ? 'master' : body?.scope === 'all' ? 'all' : undefined;
    const result = await restoreBundle(userId, exchange, { replace, scope });
    const summary =
      result.scope === 'all'
        ? `已全量恢复工作台：母简历 ${result.revisions} 次修订（${result.facts} 段）、${result.jobs} 个岗位、${result.drafts} 份草稿、${result.finals} 份定稿、${result.applications} 条投递记录、${result.skillsGrowth} 条技能成长记录`
        : `已恢复母简历：${result.revisions} 次修订，最后一份 ${result.facts} 段（可见 ${result.visible} 段）`;
    return NextResponse.json({ ...result, message: summary });
  } catch (error) {
    return transferFailure(error);
  }
}
