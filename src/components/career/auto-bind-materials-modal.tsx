'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Link2, Loader2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { hasModel, modelHeaders, put, post } from '@/lib/career/client';
import {
  MATERIAL_ROLE_BADGE,
  type MaterialBindingStrictness,
  type MaterialPositioning,
  type RecommendMasterMaterialsResponse,
} from '@/lib/career/materials-types';

export interface AutoBindMaterialsModalProps {
  open: boolean;
  onClose: () => void;
  targetGroup?: string;
  onlyMaterialIds?: string[];
  onBound: (message: string) => Promise<void> | void;
}

const STRICTNESS_OPTIONS: Array<{ value: MaterialBindingStrictness; label: string; hint: string }> = [
  { value: 'strict', label: '严格高置信', hint: '优先同公司/同项目高度匹配（分值 ≥ 50）' },
  { value: 'balanced', label: '均衡推荐', hint: '兼顾同项目底稿与相关行业参考（分值 ≥ 34）' },
  { value: 'broad', label: '广泛召回', hint: '展示更多潜在可借鉴素材（分值 ≥ 20）' },
];

function pairKey(group: string, materialId: string): string {
  return `${group}:::${materialId}`;
}

function AutoBindMaterialsModalBody(props: AutoBindMaterialsModalProps) {
  const [strictness, setStrictness] = useState<MaterialBindingStrictness>('balanced');
  const [loading, setLoading] = useState(true);
  const [aiLoading, setAiLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<RecommendMasterMaterialsResponse | null>(null);
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
  const [posMap, setPosMap] = useState<Record<string, MaterialPositioning>>({});

  const applyResponse = (res: RecommendMasterMaterialsResponse) => {
    setData(res);
    const nextChecked: Record<string, boolean> = {};
    const nextPos: Record<string, MaterialPositioning> = {};
    for (const g of res.groups) {
      for (const c of g.candidates) {
        const key = pairKey(g.group, c.material.id);
        nextChecked[key] = c.defaultChecked;
        nextPos[c.material.id] = c.suggestedPositioning;
      }
    }
    setCheckedMap(nextChecked);
    setPosMap((prev) => ({ ...nextPos, ...prev }));
  };

  useEffect(() => {
    let cancelled = false;
    post<RecommendMasterMaterialsResponse>('/api/career/master/recommend-materials', {
      strictness,
      onlyMaterialIds: props.onlyMaterialIds,
      targetGroup: props.targetGroup,
      useAi: false,
    })
      .then((res) => {
        if (!cancelled) applyResponse(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '计算推荐失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [strictness, props.onlyMaterialIds, props.targetGroup]);

  const handleAiRefine = async () => {
    if (!hasModel()) {
      setError('尚未配置 AI 模型，可在右上角设置中添加模型；当前已使用本地智能算法推荐。');
      return;
    }
    setAiLoading(true);
    setError('');
    try {
      const res = await post<RecommendMasterMaterialsResponse>(
        '/api/career/master/recommend-materials',
        {
          strictness,
          onlyMaterialIds: props.onlyMaterialIds,
          targetGroup: props.targetGroup,
          useAi: true,
        },
        modelHeaders(),
      );
      applyResponse(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 语义精排失败');
    } finally {
      setAiLoading(false);
    }
  };

  const selectedCount = useMemo(
    () => Object.values(checkedMap).filter(Boolean).length,
    [checkedMap],
  );

  const selectAllVisible = (onlyHighConfidence: boolean) => {
    if (!data) return;
    const next: Record<string, boolean> = {};
    for (const g of data.groups) {
      for (const c of g.candidates) {
        next[pairKey(g.group, c.material.id)] = onlyHighConfidence ? c.matchScore >= 44 : true;
      }
    }
    setCheckedMap(next);
  };

  const handleBindConfirm = async () => {
    if (!data) return;
    const byMaterial = new Map<string, Set<string>>();
    for (const g of data.groups) {
      for (const c of g.candidates) {
        if (!checkedMap[pairKey(g.group, c.material.id)]) continue;
        const set = byMaterial.get(c.material.id) ?? new Set<string>();
        set.add(g.group);
        byMaterial.set(c.material.id, set);
      }
    }
    const bindings = Array.from(byMaterial.entries()).map(([materialId, groupsSet]) => ({
      materialId,
      addGroups: Array.from(groupsSet),
      positioning: posMap[materialId],
    }));
    if (bindings.length === 0) {
      setError('请至少勾选 1 组「经历 ↔ 素材」关联再确认');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await put<{ updatedCount: number }>('/api/career/master/recommend-materials', {
        bindings,
      });
      await props.onBound(`已智能绑定 ${res.updatedCount} 份素材到对应简历经历`);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存绑定失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 text-sm">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">匹配阈值：</span>
          {STRICTNESS_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              title={opt.hint}
              disabled={loading || aiLoading}
              onClick={() => {
                setLoading(true);
                setError('');
                setStrictness(opt.value);
              }}
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${
                strictness === opt.value
                  ? 'border-brand bg-brand text-brand-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={loading || aiLoading || !data || data.totalRecommendedCount === 0}
            onClick={() => selectAllVisible(true)}
          >
            全选高置信
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={loading || aiLoading || !data || data.totalRecommendedCount === 0}
            onClick={() => selectAllVisible(false)}
          >
            全部勾选
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={loading || aiLoading || !data || data.totalRecommendedCount === 0}
            onClick={() => void handleAiRefine()}
          >
            {aiLoading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Sparkles className="mr-1 h-3 w-3" />}
            AI 语义精排
          </Button>
        </div>
      </div>

      {data?.refinedByAi && (
        <div className="rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200">
          已完成 AI 语义复核，为您微调了角色区分与推荐理由；确认无误后点击底部「确认绑定」。
        </div>
      )}

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在分析你的简历经历与项目素材相似度…
        </div>
      ) : !data || data.groups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
          简历底稿中暂时没有「工作经历 / 项目经历」分组，请先在简历底稿中导入或新增至少一段经历。
        </div>
      ) : data.totalRecommendedCount === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground space-y-2">
          <p>在当前「{STRICTNESS_OPTIONS.find((o) => o.value === strictness)?.label}」阈值下没有找到新的待绑定素材（可能均已绑定，或词面差异较大）。</p>
          {strictness !== 'broad' && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setLoading(true);
                setStrictness('broad');
              }}
            >
              试试「广泛召回」查看潜在参考素材
            </Button>
          )}
        </div>
      ) : (
        <div className="max-h-[54vh] space-y-3 overflow-y-auto pr-1">
          {data.groups.map((g) => (
            <div key={g.group} className="rounded-lg border border-border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
                <div className="min-w-0">
                  <span className="mr-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {g.section}
                  </span>
                  <span className="font-medium text-foreground">{g.headerText || g.group}</span>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  已绑 {g.existingLinkedCount} 份 · 新推荐 {g.candidates.length} 份
                </span>
              </div>

              {g.candidates.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">本段暂无新推荐素材。</p>
              ) : (
                <div className="mt-2 space-y-2">
                  {g.candidates.map((cand) => {
                    const key = pairKey(g.group, cand.material.id);
                    const checked = Boolean(checkedMap[key]);
                    const pos = posMap[cand.material.id] ?? cand.suggestedPositioning;
                    const badge = MATERIAL_ROLE_BADGE[pos];
                    return (
                      <div
                        key={cand.material.id}
                        className={`rounded-md border p-2.5 transition ${
                          checked
                            ? 'border-sky-300 bg-sky-50/60 dark:border-sky-800 dark:bg-sky-950/30'
                            : 'border-border bg-background'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={checked}
                              onChange={(e) =>
                                setCheckedMap((prev) => ({ ...prev, [key]: e.target.checked }))
                              }
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-foreground">{cand.material.title}</span>
                                <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                                  匹配 {cand.matchScore}分
                                </span>
                                <span className={`rounded border px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}>
                                  {badge.shortLabel}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                                {cand.matchReasons.map((r) => (
                                  <span key={r} className="rounded bg-muted px-1.5 py-0.5">
                                    {r}
                                  </span>
                                ))}
                              </div>
                              <p className="mt-1 text-[11px] text-muted-foreground/90">{cand.roleReason}</p>
                            </div>
                          </label>

                          <select
                            aria-label={`选择 ${cand.material.title} 素材角色`}
                            value={pos}
                            onChange={(e) =>
                              setPosMap((prev) => ({
                                ...prev,
                                [cand.material.id]: e.target.value as MaterialPositioning,
                              }))
                            }
                            className="h-7 rounded border border-border bg-background px-2 text-[11px] text-foreground"
                          >
                            <option value="verified_work">{MATERIAL_ROLE_BADGE.verified_work.label}</option>
                            <option value="domain_study">{MATERIAL_ROLE_BADGE.domain_study.label}</option>
                            <option value="portfolio_case">{MATERIAL_ROLE_BADGE.portfolio_case.label}</option>
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="text-xs text-muted-foreground">
          {data && data.unboundMaterialCount > 0 && (
            <span>素材库尚有 {data.unboundMaterialCount} 份未绑定经历（如果原简历没写过，也可直接在工作台「由素材新建经历」）。</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={props.onClose} disabled={saving}>
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void handleBindConfirm()}
            disabled={saving || loading || selectedCount === 0}
          >
            {saving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1 h-3.5 w-3.5" />}
            确认绑定已选 ({selectedCount})
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AutoBindMaterialsModal(props: AutoBindMaterialsModalProps) {
  const modalKey = `${props.targetGroup ?? 'all'}-${(props.onlyMaterialIds ?? []).join(',')}`;
  return (
    <Dialog open={props.open} onOpenChange={(next) => !next && props.onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Link2 className="h-4 w-4 text-brand" />
            {props.targetGroup
              ? `为「${props.targetGroup}」智能推荐关联素材`
              : '智能推荐并批量绑定「简历经历 ↔ 项目素材」'}
          </DialogTitle>
        </DialogHeader>
        {props.open && <AutoBindMaterialsModalBody key={modalKey} {...props} />}
      </DialogContent>
    </Dialog>
  );
}
