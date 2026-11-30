import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { optimizeExperienceText, type ExperienceOptimizeStyle } from '@/lib/career/model';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      text?: unknown;
      section?: unknown;
      group?: unknown;
      style?: unknown;
    };
    const config = extractAIConfig(request);
    if (!config.apiKey && !isLocalBaseURL(config.baseURL)) {
      return NextResponse.json(
        { error: '请先点右上角「设置」填写模型密钥（支持内置预设或自定义添加任意供应商）' },
        { status: 400 },
      );
    }
    const model = getModel(config);
    const validStyles = new Set<ExperienceOptimizeStyle>(['natural', 'result', 'star', 'senior', 'concise']);
    const style: ExperienceOptimizeStyle =
      typeof body.style === 'string' && validStyles.has(body.style as ExperienceOptimizeStyle)
        ? (body.style as ExperienceOptimizeStyle)
        : 'natural';
    const result = await optimizeExperienceText(model, {
      text: String(body.text ?? ''),
      section: typeof body.section === 'string' ? body.section : undefined,
      group: typeof body.group === 'string' ? body.group : undefined,
      style,
    });
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
