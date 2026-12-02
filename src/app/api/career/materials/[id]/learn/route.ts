import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { sendMaterialToGrowth } from '@/lib/career/materials';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    const result = await sendMaterialToGrowth(
      userId,
      id,
      {
        targetJobIds: Array.isArray(body.targetJobIds) ? body.targetJobIds.map(String) : undefined,
        directionName: typeof body.directionName === 'string' ? body.directionName : undefined,
        generatePlan: body.generatePlan === true,
      },
      model,
    );
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
