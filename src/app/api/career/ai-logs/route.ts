import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  clearAiTraceLogs,
  formatAiTraceLogsAsText,
  listAiTraceLogs,
  type AiTraceCategory,
  type AiTraceStatus,
} from '@/lib/career/optimizer/ai-trace-log';
import { getVaultRagStats } from '@/lib/career/optimizer/vault-rag';

export const dynamic = 'force-dynamic';

const VALID_CATEGORIES = new Set<AiTraceCategory>(['llm', 'embedding', 'rag', 'agent', 'compose']);
const VALID_STATUSES = new Set<AiTraceStatus>(['start', 'ok', 'fallback', 'error']);

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const sp = request.nextUrl.searchParams;
    const rawLimit = Number(sp.get('limit') ?? '80');
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(300, Math.floor(rawLimit))) : 80;

    const rawCategory = sp.get('category') ?? '';
    const categories = rawCategory
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is AiTraceCategory => VALID_CATEGORIES.has(s as AiTraceCategory));

    const rawStatus = (sp.get('status') ?? '').trim().toLowerCase();
    const status = VALID_STATUSES.has(rawStatus as AiTraceStatus)
      ? (rawStatus as AiTraceStatus)
      : undefined;

    const order = sp.get('order') === 'asc' ? 'asc' : 'desc';
    const format = sp.get('format') === 'text' ? 'text' : 'json';

    const [ragStats, logsResult] = await Promise.all([
      getVaultRagStats(userId).catch(() => null),
      Promise.resolve(
        listAiTraceLogs({
          limit,
          ...(categories.length > 0 ? { categories } : {}),
          ...(status ? { status } : {}),
          order,
        }),
      ),
    ]);

    if (format === 'text') {
      return new NextResponse(formatAiTraceLogsAsText(logsResult.entries, ragStats), {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    return NextResponse.json(
      {
        count: logsResult.entries.length,
        totalBuffered: logsResult.totalBuffered,
        ragStats,
        logs: logsResult.entries,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    clearAiTraceLogs();
    return NextResponse.json(
      { cleared: true },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return failure(error);
  }
}
