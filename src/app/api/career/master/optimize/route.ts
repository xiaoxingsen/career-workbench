import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  optimizeExperienceGroup,
  optimizeExperienceText,
  type DirectionContext,
  type ExperienceOptimizeStyleOrCustom,
} from '@/lib/career/model';

const VALID_STYLES = new Set<ExperienceOptimizeStyleOrCustom>([
  'natural',
  'result',
  'star',
  'senior',
  'concise',
  'custom',
]);

function parseDirectionContext(raw: unknown): DirectionContext | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as { name?: unknown; focusKeywords?: unknown; prioritySkills?: unknown; pitchHint?: unknown };
  if (typeof obj.name !== 'string' || !obj.name.trim()) return undefined;
  return {
    name: obj.name.trim().slice(0, 60),
    focusKeywords: Array.isArray(obj.focusKeywords)
      ? obj.focusKeywords.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 12)
      : undefined,
    prioritySkills: Array.isArray(obj.prioritySkills)
      ? obj.prioritySkills.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 8)
      : undefined,
    pitchHint: typeof obj.pitchHint === 'string' ? obj.pitchHint.trim().slice(0, 300) : undefined,
  };
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      mode?: unknown;
      text?: unknown;
      bullets?: unknown;
      siblingBullets?: unknown;
      customInstruction?: unknown;
      backgroundContext?: unknown;
      direction?: unknown;
      deepReview?: unknown;
      jdText?: unknown;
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
    const style: ExperienceOptimizeStyleOrCustom =
      typeof body.style === 'string' && VALID_STYLES.has(body.style as ExperienceOptimizeStyleOrCustom)
        ? (body.style as ExperienceOptimizeStyleOrCustom)
        : 'natural';
    const section = typeof body.section === 'string' ? body.section : undefined;
    const group = typeof body.group === 'string' ? body.group : undefined;
    const customInstruction = typeof body.customInstruction === 'string' ? body.customInstruction : undefined;
    const backgroundContext = typeof body.backgroundContext === 'string' ? body.backgroundContext : undefined;
    const direction = parseDirectionContext(body.direction);
    const deepReview = body.deepReview === true;
    const jdText = typeof body.jdText === 'string' ? body.jdText : undefined;

    if (body.mode === 'group' || Array.isArray(body.bullets)) {
      const bullets = Array.isArray(body.bullets)
        ? body.bullets
            .filter((item): item is { id: string; text: string } =>
              Boolean(item && typeof (item as { id?: unknown }).id === 'string' && typeof (item as { text?: unknown }).text === 'string'),
            )
            .map((item) => ({ id: item.id, text: item.text.trim() }))
            .filter((item) => item.id && item.text)
        : [];
      if (bullets.length === 0) {
        return NextResponse.json({ error: '请提供至少一条要点进行整段优化' }, { status: 400 });
      }
      const result = await optimizeExperienceGroup(model, {
        section,
        group: group || section || '当前经历',
        bullets,
        style,
        customInstruction,
        backgroundContext,
        direction,
        deepReview,
        jdText,
      });
      return NextResponse.json(result);
    }

    const siblingBullets = Array.isArray(body.siblingBullets)
      ? body.siblingBullets.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : undefined;

    const result = await optimizeExperienceText(model, {
      text: String(body.text ?? ''),
      section,
      group,
      style,
      customInstruction,
      siblingBullets,
      backgroundContext,
      direction,
      deepReview,
      jdText,
    });
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
