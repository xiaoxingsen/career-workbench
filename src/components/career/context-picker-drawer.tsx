'use client';

import { useEffect, useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Eye, FileText, ShieldCheck, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { request } from '@/lib/career/client';
import {
  MATERIAL_ROLE_BADGE,
  type MaterialPositioning,
  type MaterialRecommendation,
  type ReferenceMaterialView,
} from '@/lib/career/materials-types';
import { MaterialDetailDrawer } from './material-detail-drawer';

export interface ContextPickerFactOption {
  id: string;
  section: string;
  group: string;
  text: string;
}

interface ContextPickerDrawerProps {
  /** Available confirmed bullets from master resume to optionally mount as read-only context */
  availableFacts?: ContextPickerFactOption[];
  availableMaterials?: ReferenceMaterialView[];
  onMaterialUpdated?: () => Promise<void>;
  selectedFactIds: string[];
  onChangeFactIds: (ids: string[]) => void;
  selectedMaterialIds: string[];
  onChangeMaterialIds: (ids: string[]) => void;
  includeGlobalSkeleton: boolean;
  onChangeIncludeGlobalSkeleton: (next: boolean) => void;
  /** Optional target jobId for job-aware auto-recommended materials sorting & badges */
  jobId?: string;
  /** Optional preview callback that calls previewPromptOnly=true */
  onPreviewPrompt?: () => Promise<{ previewPrompt?: string; estimatedChars?: number; promptPackName?: string } | null>;
  compact?: boolean;
}

export function ContextPickerDrawer(props: ContextPickerDrawerProps) {
  const [open, setOpen] = useState(false);
  const [materials, setMaterials] = useState<ReferenceMaterialView[]>([]);
  const [recMap, setRecMap] = useState<Record<string, { matchScore: number; reason: string }>>({});
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [previewData, setPreviewData] = useState<{ text: string; chars: number; packName?: string } | null>(null);
  const [inspectMaterial, setInspectMaterial] = useState<ReferenceMaterialView | null>(null);

  const hasAvailableMaterials = props.availableMaterials !== undefined;
  useEffect(() => {
    const key = props.jobId ?? '';
    if (!open || loadedFor === key || (hasAvailableMaterials && !props.jobId)) return;
    let current = true;
    const matReq = hasAvailableMaterials ? Promise.resolve(null)
      : request<{ items: ReferenceMaterialView[] }>('/api/career/materials?limit=60');
    const recReq = props.jobId
      ? request<{ recommendations?: MaterialRecommendation[] }>(
          `/api/career/materials/recommend?jobId=${encodeURIComponent(props.jobId)}&limit=12`,
        ).catch(() => null)
      : Promise.resolve(null);
    Promise.all([matReq, recReq]).then(([res, recRes]) => {
      if (!current) return;
      if (res) setMaterials(res.items ?? []);
      const nextRec: Record<string, { matchScore: number; reason: string }> = {};
      for (const r of recRes?.recommendations ?? []) {
        nextRec[r.material.id] = { matchScore: r.matchScore, reason: r.matchReasons[0] ?? '贴合目标岗位' };
      }
      setRecMap(nextRec);
      setLoadedFor(key);
    }).catch(() => {});
    return () => { current = false; };
  }, [open, loadedFor, props.jobId, hasAvailableMaterials]);

  const toggleFact = (id: string) => {
    if (props.selectedFactIds.includes(id)) {
      props.onChangeFactIds(props.selectedFactIds.filter((x) => x !== id));
    } else if (props.selectedFactIds.length < 3) {
      props.onChangeFactIds([...props.selectedFactIds, id]);
    }
  };

  const toggleMaterial = (id: string) => {
    if (props.selectedMaterialIds.includes(id)) {
      props.onChangeMaterialIds(props.selectedMaterialIds.filter((x) => x !== id));
    } else if (props.selectedMaterialIds.length < 4) {
      props.onChangeMaterialIds([...props.selectedMaterialIds, id]);
    }
  };

  const filteredMats = useMemo(() => {
    if (!open) return [];
    const q = search.trim().toLowerCase();
    const sorted = (props.availableMaterials ?? materials).filter((m) => m.status !== 'archived').sort((a, b) => {
      const aRec = recMap[a.id]?.matchScore ?? 0;
      const bRec = recMap[b.id]?.matchScore ?? 0;
      if (aRec !== bRec) return bRec - aRec;
      const aSel = props.selectedMaterialIds.includes(a.id) ? 1 : 0;
      const bSel = props.selectedMaterialIds.includes(b.id) ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      return b.valueScore - a.valueScore;
    });
    if (!q) return sorted;
    return sorted.filter((m) =>
      `${m.title} ${m.summary} ${m.category} ${m.domains.join(' ')}`.toLowerCase().includes(q),
    );
  }, [open, materials, props.availableMaterials, recMap, props.selectedMaterialIds, search]);

  const topRecommendedIds = useMemo(
    () =>
      Object.entries(recMap)
        .sort((a, b) => b[1].matchScore - a[1].matchScore)
        .slice(0, 3)
        .map(([id]) => id),
    [recMap],
  );

  const handlePreview = async () => {
    if (!props.onPreviewPrompt) return;
    setPreviewing(true);
    try {
      const res = await props.onPreviewPrompt();
      if (res?.previewPrompt) {
        setPreviewData({
          text: res.previewPrompt,
          chars: res.estimatedChars ?? res.previewPrompt.length,
          packName: res.promptPackName,
        });
      }
    } finally {
      setPreviewing(false);
    }
  };

  const totalSelected = props.selectedFactIds.length + props.selectedMaterialIds.length;

  return (
    <div className="rounded-lg border border-zinc-200/80 bg-white/80 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 font-medium text-zinc-700 hover:text-zinc-950 dark:text-zinc-300"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <BookOpen className="h-3.5 w-3.5 text-sky-600" />
          <span>本次用料（简历上下文 &amp; 公司素材）</span>
          {totalSelected > 0 && (
            <span className="rounded-full bg-sky-100 px-1.5 py-0.2 text-[10px] text-sky-800 dark:bg-sky-950 dark:text-sky-300">
              已挂 {totalSelected} 项
            </span>
          )}
        </button>

        <div className="flex items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-zinc-500">
            <input
              type="checkbox"
              checked={props.includeGlobalSkeleton}
              onChange={(e) => props.onChangeIncludeGlobalSkeleton(e.target.checked)}
            />
            <span>全局只读骨架</span>
          </label>
          {props.onPreviewPrompt && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-1.5 text-[10px] text-zinc-600"
              disabled={previewing}
              onClick={() => void handlePreview()}
            >
              <Eye className="mr-1 h-3 w-3" />
              {previewing ? '生成预览…' : '预览完整 Prompt'}
            </Button>
          )}
        </div>
      </div>

      {open && (
        <div className="space-y-2.5 border-t border-zinc-100 p-2.5 dark:border-zinc-800">
          <div className="flex items-center gap-1.5 rounded bg-sky-50/70 px-2 py-1 text-[10px] text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>
              防串位隔离已启用：只有标为「本人参与」的素材允许补全本人动作与口径；其余专题/作品集素材仅限术语借鉴，若偷带外部数字会自动亮红标提醒。
            </span>
          </div>

          {props.availableFacts && props.availableFacts.length > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between font-medium text-zinc-700 dark:text-zinc-300">
                <span className="inline-flex items-center gap-1">
                  <FileText className="h-3 w-3 text-zinc-500" />
                  关联母简历要点（最多 3 条，仅供术语与口径对齐）
                </span>
                <span className="text-[10px] text-zinc-400">{props.selectedFactIds.length}/3</span>
              </div>
              <div className="max-h-28 space-y-1 overflow-y-auto rounded border border-zinc-100 p-1.5 dark:border-zinc-800">
                {props.availableFacts.slice(0, 20).map((f) => {
                  const checked = props.selectedFactIds.includes(f.id);
                  return (
                    <label key={f.id} className="flex cursor-pointer items-start gap-1.5 rounded px-1 py-0.5 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && props.selectedFactIds.length >= 3}
                        onChange={() => toggleFact(f.id)}
                        className="mt-0.5"
                      />
                      <span className="line-clamp-1 text-zinc-700 dark:text-zinc-300">
                        <span className="mr-1 text-zinc-400">[{f.group.slice(0, 14)}]</span>
                        {f.text}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-zinc-700 dark:text-zinc-300">
              <div className="flex flex-wrap items-center gap-1.5">
                <span>挂载公司 / 行业参考素材（最多 4 条）</span>
                {topRecommendedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => props.onChangeMaterialIds(topRecommendedIds)}
                    className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    一键勾选本岗推荐 Top {topRecommendedIds.length}
                  </button>
                )}
              </div>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选素材…"
                className="h-6 w-36 rounded border border-zinc-200 bg-white px-2 text-[10px] dark:border-zinc-700 dark:bg-zinc-900"
              />
            </div>
            {filteredMats.length === 0 ? (
              <div className="rounded border border-dashed border-zinc-200 py-2 text-center text-[10px] text-zinc-400 dark:border-zinc-800">
                暂无可挂载的公司/行业素材（可在「项目素材库」页上传）
              </div>
            ) : (
              <div className={`space-y-1 overflow-y-auto rounded border border-zinc-100 p-1.5 dark:border-zinc-800 ${props.compact ? 'max-h-28' : 'max-h-36'}`}>
                {filteredMats.slice(0, 25).map((m) => {
                  const checked = props.selectedMaterialIds.includes(m.id);
                  const badge = MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned;
                  const rec = recMap[m.id];
                  return (
                    <label key={m.id} className="flex cursor-pointer items-start gap-1.5 rounded px-1 py-0.5 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && props.selectedMaterialIds.length >= 4}
                        onChange={() => toggleMaterial(m.id)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            <span className={`rounded border px-1 text-[9px] font-medium ${badge.badgeClass}`}>{badge.shortLabel}</span>
                            {rec && (
                              <span
                                title={rec.reason}
                                className="rounded bg-emerald-100 px-1 text-[9px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                              >
                                🎯 本岗推荐 {rec.matchScore}分
                              </span>
                            )}
                            <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">{m.title}</span>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setInspectMaterial(m);
                            }}
                            className="shrink-0 rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[9px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                          >
                            详情
                          </button>
                        </div>
                        {rec ? (
                          <p className="line-clamp-1 text-[10px] text-emerald-700 dark:text-emerald-300">{rec.reason}</p>
                        ) : (
                          m.summary && <p className="line-clamp-1 text-[10px] text-zinc-500">{m.summary}</p>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {previewData && (
        <div className="border-t border-zinc-200 bg-zinc-50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-semibold text-zinc-800 dark:text-zinc-200">
              最终发给 AI 的完整 Prompt 预览{previewData.packName ? ` · ${previewData.packName}` : ''}（约 {previewData.chars} 字符）
            </span>
            <button type="button" onClick={() => setPreviewData(null)} className="text-zinc-400 hover:text-zinc-700">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-zinc-200 bg-white p-2 font-mono text-[10px] leading-4 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
            {previewData.text}
          </pre>
        </div>
      )}

      <MaterialDetailDrawer
        open={Boolean(inspectMaterial)}
        material={inspectMaterial}
        onClose={() => setInspectMaterial(null)}
        onUpdated={(updated) => {
          setInspectMaterial(updated);
          if (props.onMaterialUpdated) void props.onMaterialUpdated();
          setMaterials((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        }}
      />
    </div>
  );
}
