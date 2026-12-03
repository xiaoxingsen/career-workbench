import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { listDiscoveredJobs } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { runAiSemanticReview } from '@/lib/career/matching/evaluator';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { lensId?: string };
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    const res = await runAiSemanticReview(userId, id, model, { lensId: body.lensId });
    const listing = await listDiscoveredJobs(userId, { lensId: body.lensId });
    const item = listing.items.find((j) => j.id === id) ?? null;
    return NextResponse.json({ ...res, item });
  } catch (error) {
    return failure(error);
  }
}
