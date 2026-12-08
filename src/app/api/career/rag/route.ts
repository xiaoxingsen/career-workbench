import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  ensureVaultRagIndex,
  extractEmbeddingConfigFromRequest,
  getVaultRagStats,
  retrieveVaultRagChunks,
} from '@/lib/career/optimizer/vault-rag';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const stats = await getVaultRagStats(userId);
    return NextResponse.json(stats);
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const body = (await request.json().catch(() => ({}))) as {
      action?: unknown;
      query?: unknown;
      topK?: unknown;
      pinnedMaterialIds?: unknown;
    };

    if (body.action === 'search' && typeof body.query === 'string' && body.query.trim()) {
      const pinnedMaterialIds = Array.isArray(body.pinnedMaterialIds)
        ? body.pinnedMaterialIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined;
      const topK = typeof body.topK === 'number' ? body.topK : 8;
      const result = await retrieveVaultRagChunks({
        userId,
        query: body.query.trim(),
        topK,
        pinnedMaterialIds,
        embeddingConfig: extractEmbeddingConfigFromRequest(request),
      });
      return NextResponse.json(result);
    }

    const indexStats = await ensureVaultRagIndex(userId);
    return NextResponse.json(indexStats);
  } catch (error) {
    return failure(error);
  }
}
