import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { formatSectionLocally, formatSectionWithAI } from '@/lib/career/section-schemas';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const body = (await request.json().catch(() => ({}))) as {
      section?: unknown;
      rawText?: unknown;
      customHint?: unknown;
    };

    const section = String(body.section ?? '').trim();
    const rawText = String(body.rawText ?? '').trim();
    const customHint = typeof body.customHint === 'string' ? body.customHint.trim() : undefined;

    if (!section) {
      return NextResponse.json({ error: '请指定目标板块名称' }, { status: 400 });
    }
    if (!rawText) {
      return NextResponse.json({ error: '请先输入或粘贴需要转换的原文内容' }, { status: 400 });
    }

    const config = extractAIConfig(request);
    const hasCreds = Boolean(config.apiKey || isLocalBaseURL(config.baseURL));

    if (!hasCreds) {
      const local = formatSectionLocally(section, rawText);
      return NextResponse.json({
        ...local,
        warnings: [
          ...local.warnings,
          '未配置 AI 模型密钥，已按本地结构化规则拆解；在右上角「设置」配置模型后可使用 AI 一键深度规范化。',
        ],
      });
    }

    const model = getModel(config);
    const result = await formatSectionWithAI(model, { section, rawText, customHint });
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
