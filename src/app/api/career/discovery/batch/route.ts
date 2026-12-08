import { NextRequest, NextResponse } from 'next/server';
import {
  batchMutateDiscoveredJobs,
  type BatchDiscoveryInput,
  type DiscoveryJobStatus,
} from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

const ALLOWED_SCOPES = new Set(['selected', 'ignored', 'filtered', 'empty_jd']);

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const ids = Array.isArray(body.ids)
      ? body.ids.map((x) => String(x ?? '').trim()).filter(Boolean)
      : [];

    let payload: BatchDiscoveryInput;
    if (action === 'delete') {
      const scopeRaw = typeof body.scope === 'string' ? body.scope.trim() : 'selected';
      const scope = (ALLOWED_SCOPES.has(scopeRaw) ? scopeRaw : 'selected') as
        | 'selected'
        | 'ignored'
        | 'filtered'
        | 'empty_jd';
      payload = { action: 'delete', ids, scope };
    } else if (action === 'set_status') {
      const status = typeof body.status === 'string' ? body.status.trim() : '';
      payload = {
        action: 'set_status',
        ids,
        status: status as DiscoveryJobStatus,
      };
    } else if (action === 'blacklist_companies') {
      payload = {
        action: 'blacklist_companies',
        ids,
        removeJobs: body.removeJobs === true,
      };
    } else {
      return NextResponse.json({ error: '不支持的批量操作类型' }, { status: 400 });
    }

    const result = await batchMutateDiscoveredJobs(userId, payload);
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
