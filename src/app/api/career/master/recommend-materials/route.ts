import { generateText } from 'ai';
import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  applyMaterialBindingsToMaster,
  recommendMaterialBindingsForMaster,
} from '@/lib/career/materials';
import type {
  MaterialBindingStrictness,
  MaterialPositioning,
} from '@/lib/career/materials-types';

const VALID_POS = new Set<MaterialPositioning>([
  'verified_work',
  'domain_study',
  'portfolio_case',
  'unassigned',
]);

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const body = (await request.json().catch(() => ({}))) as {
      strictness?: unknown;
      maxPerGroup?: unknown;
      onlyMaterialIds?: unknown;
      targetGroup?: unknown;
      useAi?: unknown;
    };

    const strictness: MaterialBindingStrictness =
      body.strictness === 'strict' || body.strictness === 'broad' ? body.strictness : 'balanced';

    const result = await recommendMaterialBindingsForMaster(userId, {
      strictness,
      maxPerGroup: typeof body.maxPerGroup === 'number' ? body.maxPerGroup : undefined,
      onlyMaterialIds: Array.isArray(body.onlyMaterialIds)
        ? body.onlyMaterialIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        : undefined,
      targetGroup: typeof body.targetGroup === 'string' ? body.targetGroup : undefined,
    });

    if (body.useAi === true && result.totalRecommendedCount > 0) {
      const config = extractAIConfig(request);
      const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
      if (model) {
        try {
          const compactGroups = result.groups
            .filter((g) => g.candidates.length > 0)
            .slice(0, 6)
            .map((g) => ({
              group: g.group,
              header: g.headerText,
              candidates: g.candidates.map((c) => ({
                materialId: c.material.id,
                title: c.material.title,
                summary: c.material.summary.slice(0, 120),
                score: c.matchScore,
                suggestedPositioning: c.suggestedPositioning,
              })),
            }));

          const prompt = [
            '请作为资深职业顾问，校验以下「简历经历 ↔ 参考素材」关联推荐是否合理，输出纯 JSON（不要 markdown 代码块）：',
            '格式：{"adjustments":[{"group":"经历group","materialId":"id","scoreDelta":0,"reason":"简短关联理由","positioning":"verified_work或domain_study"}]}',
            '规则：',
            '1. verified_work（我的项目底稿）仅用于与该段经历明显同公司/同项目的内部材料；跨公司行业参考或方案标为 domain_study（行业参考案例）；',
            '2. scoreDelta 范围 -20 到 +15；确实强相关加分，明显无关减分。',
            JSON.stringify(compactGroups),
          ].join('\n');

          const aiRes = await generateText({ model, prompt });
          const jsonMatch = /\{[\s\S]*\}/.exec(aiRes.text);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]) as {
              adjustments?: Array<{
                group?: string;
                materialId?: string;
                scoreDelta?: number;
                reason?: string;
                positioning?: string;
              }>;
            };
            const adjMap = new Map<string, NonNullable<typeof parsed.adjustments>[number]>();
            for (const a of parsed.adjustments ?? []) {
              if (a.group && a.materialId) {
                adjMap.set(`${a.group}::${a.materialId}`, a);
              }
            }
            for (const g of result.groups) {
              for (const c of g.candidates) {
                const adj = adjMap.get(`${g.group}::${c.material.id}`);
                if (!adj) continue;
                if (typeof adj.scoreDelta === 'number' && Number.isFinite(adj.scoreDelta)) {
                  const delta = Math.max(-20, Math.min(15, Math.round(adj.scoreDelta)));
                  c.matchScore = Math.max(0, Math.min(100, c.matchScore + delta));
                }
                if (typeof adj.reason === 'string' && adj.reason.trim()) {
                  c.matchReasons = [adj.reason.trim(), ...c.matchReasons.slice(0, 2)];
                }
                if (
                  c.material.positioning === 'unassigned' &&
                  typeof adj.positioning === 'string' &&
                  VALID_POS.has(adj.positioning as MaterialPositioning) &&
                  adj.positioning !== 'unassigned'
                ) {
                  c.suggestedPositioning = adj.positioning as MaterialPositioning;
                }
              }
              g.candidates.sort((a, b) => b.matchScore - a.matchScore);
              g.candidates.forEach((c, idx) => {
                c.defaultChecked = idx < 3 && c.matchScore >= 44;
              });
            }
            result.refinedByAi = true;
          }
        } catch {
          // Safe fallback to deterministic scoring
        }
      }
    }

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const body = (await request.json().catch(() => ({}))) as {
      bindings?: Array<{
        materialId?: unknown;
        addGroups?: unknown;
        positioning?: unknown;
      }>;
    };

    const bindings = Array.isArray(body.bindings)
      ? body.bindings
          .filter(
            (b): b is { materialId: string; addGroups?: unknown; positioning?: unknown } =>
              Boolean(b && typeof b.materialId === 'string' && b.materialId.trim()),
          )
          .map((b) => ({
            materialId: b.materialId.trim(),
            addGroups: Array.isArray(b.addGroups)
              ? b.addGroups.filter((g): g is string => typeof g === 'string' && g.trim() !== '')
              : [],
            positioning:
              typeof b.positioning === 'string' && VALID_POS.has(b.positioning as MaterialPositioning)
                ? (b.positioning as MaterialPositioning)
                : undefined,
          }))
      : [];

    if (bindings.length === 0) {
      throw Object.assign(new Error('请至少勾选 1 组推荐素材再绑定'), { status: 400 });
    }

    const updated = await applyMaterialBindingsToMaster(userId, bindings);
    return NextResponse.json(updated);
  } catch (error) {
    return failure(error);
  }
}
