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
        ? `已全量恢复工作台：母简历 ${result.revisions} 次修订（${result.facts} 段）、目标岗位 ${result.jobs} 个、草稿 ${result.drafts} 份、定稿 ${result.finals} 份、投递台账 ${result.applications} 条、发现岗位 ${result.discoveredJobs} 条（含收藏 ${result.shortlistedJobs} 条）、投递队列 ${result.deliveryQueue} 条、参考素材 ${result.referenceMaterials} 条、求职方向 ${result.targetDirections} 个（含自定义 ${result.customDirections} 个）、技能成长 ${result.skillsGrowth} 条`
        : `已恢复母简历：${result.revisions} 次修订，最后一份 ${result.facts} 段（可见 ${result.visible} 段）`;
    return NextResponse.json({ ...result, message: summary });
  } catch (error) {
    return transferFailure(error);
  }
}
