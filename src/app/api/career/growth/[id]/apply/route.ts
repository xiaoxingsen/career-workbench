import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { applySkillToDrafts } from '@/lib/career/growth';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const draftIds = Array.isArray(body.draftIds) ? body.draftIds.map(String).filter(Boolean) : [];
    if (draftIds.length === 0) {
      return NextResponse.json({ error: '请先选择至少一个需要联动更新的岗位草稿' }, { status: 400 });
    }
    const config = extractAIConfig(request);
    const model = config.apiKey ? getModel(config) : undefined;
    const result = await applySkillToDrafts(
      userId,
      id,
      draftIds,
      model,
      typeof body.learnedText === 'string' ? body.learnedText : undefined,
    );
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
