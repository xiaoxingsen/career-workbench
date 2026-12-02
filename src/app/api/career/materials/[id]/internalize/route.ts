import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { internalizeMaterialToMaster, type MaterialPositioning } from '@/lib/career/materials';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    const result = await internalizeMaterialToMaster(
      userId,
      id,
      {
        text: String(body.text ?? ''),
        positioning: (body.positioning as MaterialPositioning) ?? 'unassigned',
        section:
          typeof body.section === 'string'
            ? (body.section as '项目经历' | '工作经历' | '专业技能')
            : undefined,
        group: typeof body.group === 'string' ? body.group : undefined,
        delivery:
          typeof body.delivery === 'string'
            ? (body.delivery as 'prototype' | 'pilot' | 'live')
            : undefined,
        applyDraftIds: Array.isArray(body.applyDraftIds) ? body.applyDraftIds.map(String) : undefined,
      },
      model,
    );
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
