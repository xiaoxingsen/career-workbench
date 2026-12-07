import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  optimizeExperienceGroup,
  type DirectionContext,
  type ExperienceOptimizeStyleOrCustom,
} from '@/lib/career/model';
import { loadSelectedMaterials } from '@/lib/career/optimizer/context';
import { resolveDepthPolicyText, resolveEffectivePromptPack } from '@/lib/career/optimizer/prompts';
import { runFastOptimize } from '@/lib/career/optimizer/runner';
import { getMaster } from '@/lib/career/service';
import { detectDelivery, extractNumbers } from '@/lib/career/text';
import type { Fact, RewriteDepth } from '@/lib/career/types';

function parseRewriteDepth(raw: unknown): RewriteDepth {
  return raw === 'enrich' || raw === 'elevate' ? raw : 'faithful';
}

const VALID_STYLES = new Set<ExperienceOptimizeStyleOrCustom>([
  'natural',
  'result',
  'star',
  'senior',
  'concise',
  'custom',
]);

const STYLE_HINT_MAP: Record<ExperienceOptimizeStyleOrCustom, string> = {
  natural: '大白话干练：去掉官话和 AI 腔，像干练真人自己写的',
  result: '结果优先：先讲交付物或量化变化（禁编新数字），再讲怎么做的',
  star: 'STAR 复盘：按实际问题/目标 → 自己动手动作 → 结果自然叙事',
  senior: '资深视角：突出为什么这么做、取舍依据与跨方推进，不夸大职权',
  concise: '精简一句：删掉修饰语和虚词，直给核心动作、范围和事实结果',
  custom: '',
};

function parseDirectionContext(raw: unknown): (DirectionContext & { key?: string }) | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as { key?: unknown; name?: unknown; focusKeywords?: unknown; prioritySkills?: unknown; pitchHint?: unknown };
  if (typeof obj.name !== 'string' || !obj.name.trim()) return undefined;
  return {
    key: typeof obj.key === 'string' ? obj.key.trim().slice(0, 40) : undefined,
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
      factId?: unknown;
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
      rewriteDepth?: unknown;
      promptPackId?: unknown;
      contextFactIds?: unknown;
      materialIds?: unknown;
      includeGlobalSkeleton?: unknown;
      autoRetryOnSevereRisk?: unknown;
      previewPromptOnly?: unknown;
    };

    const previewPromptOnly = body.previewPromptOnly === true;
    const config = extractAIConfig(request);
    const hasCreds = Boolean(config.apiKey || isLocalBaseURL(config.baseURL));
    if (!previewPromptOnly && !hasCreds) {
      return NextResponse.json(
        { error: '请先点右上角「设置」填写模型密钥（支持内置预设或自定义添加任意供应商）' },
        { status: 400 },
      );
    }
    const model = hasCreds ? getModel(config) : undefined;
    const style: ExperienceOptimizeStyleOrCustom =
      typeof body.style === 'string' && VALID_STYLES.has(body.style as ExperienceOptimizeStyleOrCustom)
        ? (body.style as ExperienceOptimizeStyleOrCustom)
        : 'natural';
    const section = typeof body.section === 'string' ? body.section : '工作经历';
    const group = typeof body.group === 'string' ? body.group : section;
    const customInstruction = typeof body.customInstruction === 'string' ? body.customInstruction : undefined;
    const backgroundContext = typeof body.backgroundContext === 'string' ? body.backgroundContext : undefined;
    const direction = parseDirectionContext(body.direction);
    const deepReview = typeof body.deepReview === 'boolean' ? body.deepReview : undefined;
    const jdText = typeof body.jdText === 'string' ? body.jdText : undefined;
    const rewriteDepth = parseRewriteDepth(body.rewriteDepth);
    const promptPackId = typeof body.promptPackId === 'string' && body.promptPackId ? body.promptPackId : undefined;
    const materialIds = Array.isArray(body.materialIds)
      ? body.materialIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      : [];

    if (body.mode === 'group' || Array.isArray(body.bullets)) {
      if (!previewPromptOnly && !model) {
        return NextResponse.json(
          { error: '请先点右上角「设置」填写模型密钥（支持内置预设或自定义添加任意供应商）' },
          { status: 400 },
        );
      }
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
      const pack = await resolveEffectivePromptPack(userId, promptPackId, direction?.key);
      const materials = await loadSelectedMaterials(userId, materialIds, Math.max(pack.options.maxMaterials, 6), {
        queryText: `${bullets.map((b) => b.text).join(' ')} ${jdText ?? ''}`,
        autoLinkGroup: group || undefined,
      });
      const depthRuleText = resolveDepthPolicyText(pack, rewriteDepth);
      const result = await optimizeExperienceGroup(model, {
        section,
        group: group || section || '当前经历',
        bullets,
        style,
        rewriteDepth,
        depthRuleText,
        materials,
        customInstruction,
        backgroundContext,
        direction,
        deepReview: deepReview === true,
        jdText,
        previewPromptOnly,
      });
      return NextResponse.json(result);
    }

    const rawText = String(body.text ?? '').trim();
    if (!rawText) {
      return NextResponse.json({ error: '请先填写需要优化的工作经历内容' }, { status: 400 });
    }

    const siblingBullets = Array.isArray(body.siblingBullets)
      ? body.siblingBullets.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : undefined;
    const contextFactIds = Array.isArray(body.contextFactIds)
      ? body.contextFactIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      : [];

    const master = await getMaster(userId);
    const allFacts = (master?.facts as Fact[] | undefined) ?? [];
    const matchedFact =
      typeof body.factId === 'string'
        ? allFacts.find((f) => f.id === body.factId)
        : allFacts.find((f) => f.text.trim() === rawText && f.group === group);

    const targetFact: Fact = matchedFact
      ? { ...matchedFact, text: rawText }
      : {
          id: typeof body.factId === 'string' && body.factId ? body.factId : 'master-inline-target',
          section,
          group,
          block: group,
          kind: 'bullet',
          text: rawText,
          tags: [],
          confirmed: true,
          delivery: detectDelivery(rawText),
          numbers: extractNumbers(rawText),
          sources: [{ file: '母简历页', location: '即时编辑' }],
        };

    const combinedCustom = [
      customInstruction?.trim(),
      backgroundContext?.trim() ? `补充背景：${backgroundContext.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const result = await runFastOptimize({
      userId,
      model,
      targetFact,
      allFacts,
      siblingBullets,
      contextFactIds,
      materialIds,
      promptPackId,
      direction,
      jdText,
      rewriteDepth,
      styleHint: style === 'custom' ? undefined : STYLE_HINT_MAP[style],
      customInstruction: combinedCustom || undefined,
      deepReview,
      includeGlobalSkeleton: body.includeGlobalSkeleton !== false,
      autoRetryOnSevereRisk: typeof body.autoRetryOnSevereRisk === 'boolean' ? body.autoRetryOnSevereRisk : undefined,
      previewPromptOnly,
    });

    return NextResponse.json({
      ...result,
      style,
    });
  } catch (error) {
    return failure(error);
  }
}
