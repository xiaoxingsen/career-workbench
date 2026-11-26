import { NextRequest, NextResponse } from 'next/server';
import { getModel, extractAIConfig } from '@/lib/ai/provider';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Generates a new version for the job. Uses the model only when the user agreed to send material to it and one is configured. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = await request.json();
    let model;
    let modelNote = '';
    if (body.allowModel === true) {
      const config = extractAIConfig(request);
      if (!config.apiKey) modelNote = '未配置模型，已按本地选材生成。可在设置中配置模型后再试。';
      else model = getModel(config);
    }
    const result = await service.generateDraft(userId, id, {
      pages: body.pages === 2 ? 2 : 1,
      template: typeof body.template === 'string' ? body.template : undefined,
      allowModel: Boolean(model),
      allowProvisional: body.allowProvisional === true,
    }, model);
    return NextResponse.json({ ...result, note: modelNote ? `${modelNote} ${result.note}` : result.note }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
