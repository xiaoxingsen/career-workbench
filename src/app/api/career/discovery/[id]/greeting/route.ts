import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { generateJobGreeting } from '@/lib/career/greeting';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    return NextResponse.json(
      await generateJobGreeting(userId, id, model, {
        customPrompt: typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
