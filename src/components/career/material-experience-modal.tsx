'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { hasModel, modelHeaders, patch, post, request } from '@/lib/career/client';
import {
  MATERIAL_ROLE_BADGE,
  type MaterialPositioning,
  type MaterialRecommendation,
  type MaterialsListResponse,
  type ReferenceMaterialView,
} from '@/lib/career/materials-types';
import type { GenerateMaterialExperienceResult } from '@/lib/career/optimizer/material-experience';
import type { RewriteDepth } from '@/lib/career/types';
import { RewriteDepthSelector } from './experience-optimizer';

export interface MaterialExperienceModalProps {
  open: boolean;
  onClose: () => void;
  mode: 'master' | 'draft';
  jobId?: string;
  draftId?: string;
  draftRevision?: number;
  masterRevision?: number;
  jobLabel?: string;
  defaultSection?: '项目经历' | '工作经历';
  defaultMaterialIds?: string[];
  onCompleted: (msg: string) => Promise<void> | void;
}

interface EditableBullet {
  checked: boolean;
  text: string;
  reason: string;
  elaboratedPoints: string[];
  defenseTip?: string;
  riskFlags: GenerateMaterialExperienceResult['bullets'][number]['riskFlags'];
}

function MaterialExperienceModalBody(props: MaterialExperienceModalProps) {
  const [materials, setMaterials] = useState<ReferenceMaterialView[]>([]);
  const [recMap, setRecMap] = useState<Record<string, { matchScore: number; reason: string }>>({});
  const [matsLoading, setMatsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(() => props.defaultMaterialIds ?? []);

  const [section, setSection] = useState<'项目经历' | '工作经历'>(props.defaultSection ?? '项目经历');
  const [orgHint, setOrgHint] = useState('');
  const [roleHint, setRoleHint] = useState('');
  const [periodHint, setPeriodHint] = useState('');
  const [bulletCount, setBulletCount] = useState(3);
  const [rewriteDepth, setRewriteDepth] = useState<RewriteDepth>('enrich');
  const [customInstruction, setCustomInstruction] = useState('');

  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [generated, setGenerated] = useState<GenerateMaterialExperienceResult | null>(null);
  const [editHeader, setEditHeader] = useState('');
  const [editBullets, setEditBullets] = useState<EditableBullet[]>([]);

  useEffect(() => {
    let cancelled = false;
    const matReq = request<MaterialsListResponse>('/api/career/materials?limit=200');
    const recReq = props.jobId
      ? request<{ recommendations?: MaterialRecommendation[] }>(
          `/api/career/materials/recommend?jobId=${encodeURIComponent(props.jobId)}&limit=12`,
        ).catch(() => null)
      : Promise.resolve(null);

    Promise.all([matReq, recReq])
      .then(([res, recRes]) => {
        if (cancelled) return;
        const items = (res?.items ?? []).filter((m) => m.status !== 'archived');
        setMaterials(items);
        const nextRec: Record<string, { matchScore: number; reason: string }> = {};
        for (const r of recRes?.recommendations ?? []) {
          nextRec[r.material.id] = {
            matchScore: r.matchScore,
            reason: r.matchReasons[0] ?? '贴合本岗要求',
          };
        }
        setRecMap(nextRec);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setMatsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.jobId]);

  const filteredMaterials = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sorted = [...materials].sort((a, b) => {
      const aSel = selectedIds.includes(a.id) ? 0 : 1;
      const bSel = selectedIds.includes(b.id) ? 0 : 1;
      if (aSel !== bSel) return aSel - bSel;
      const aRec = recMap[a.id]?.matchScore ?? 0;
      const bRec = recMap[b.id]?.matchScore ?? 0;
      if (aRec !== bRec) return bRec - aRec;
      const aUnbound = a.linkedGroups.length === 0 && a.linkedFactIds.length === 0 ? 1 : 0;
      const bUnbound = b.linkedGroups.length === 0 && b.linkedFactIds.length === 0 ? 1 : 0;
      if (aUnbound !== bUnbound) return bUnbound - aUnbound;
      return b.valueScore - a.valueScore;
    });
    if (!q) return sorted;
    return sorted.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.sourceGroup.toLowerCase().includes(q) ||
        m.summary.toLowerCase().includes(q) ||
        m.domains.join(' ').toLowerCase().includes(q),
    );
  }, [materials, recMap, search, selectedIds]);

  const topRecommendedIds = useMemo(
    () =>
      Object.entries(recMap)
        .sort((a, b) => b[1].matchScore - a[1].matchScore)
        .slice(0, 3)
        .map(([id]) => id),
    [recMap],
  );

  const toggleMat = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  };

  async function handleGenerate() {
    if (selectedIds.length === 0) {
      setError('请先勾选至少 1 份公司或参考素材');
      return;
    }
    setGenerating(true);
    setError('');
    try {
      const res = await post<GenerateMaterialExperienceResult>(
        '/api/career/materials/generate-experience',
        {
          materialIds: selectedIds,
          section,
          orgHint: orgHint.trim() || undefined,
          roleHint: roleHint.trim() || undefined,
          periodHint: periodHint.trim() || undefined,
          draftId: props.draftId,
          rewriteDepth,
          bulletCount,
          customInstruction: customInstruction.trim() || undefined,
          allowLocalFallback: !hasModel(),
        },
        hasModel() ? modelHeaders() : undefined,
      );
      setGenerated(res);
      setEditHeader(res.header);
      setEditBullets(
        res.bullets.map((b) => ({
          checked: true,
          text: b.text,
          reason: b.reason,
          elaboratedPoints: b.elaboratedPoints ?? [],
          defenseTip: b.defenseTip,
          riskFlags: b.riskFlags ?? [],
        })),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '基于素材生成经历失败');
    } finally {
      setGenerating(false);
    }
  }

  async function saveToDraft(target: 'draft_only' | 'master_and_draft', provisionalInMaster = true) {
    if (!props.draftId || !generated) return;
    const pickedBullets = editBullets
      .filter((b) => b.checked && b.text.trim())
      .map((b) => ({
        text: b.text.trim(),
        elaboratedPoints: b.elaboratedPoints,
        defenseTip: b.defenseTip ?? generated.defenseTip,
      }));
    if (!editHeader.trim()) {
      setError('经历标题不能为空');
      return;
    }
    if (pickedBullets.length === 0) {
      setError('请至少勾选 1 条非空要点');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await post<{ masterRevision?: number; addedCount: number }>(
        `/api/career/drafts/${props.draftId}/add-experience`,
        {
          section: generated.section,
          header: editHeader.trim(),
          bullets: pickedBullets,
          rewriteDepth: generated.rewriteDepth,
          usedMaterials: generated.usedMaterials,
          target,
          provisionalInMaster,
          expectedRevision: props.draftRevision,
        },
      );
      const msg =
        target === 'master_and_draft'
          ? `已将新经历写入母简历（第 ${res.masterRevision ?? '?'} 版${provisionalInMaster ? '，待核准' : ''}）并同步入本岗位草稿（共 ${res.addedCount} 条要点）`
          : `已将基于素材生成的新经历加入本岗位草稿（共 ${res.addedCount} 条要点，已记入圆场账本）`;
      await props.onCompleted(msg);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存经历到草稿失败');
    } finally {
      setSaving(false);
    }
  }

  async function saveToMaster(provisional: boolean) {
    if (!generated) return;
    const pickedBullets = editBullets.filter((b) => b.checked && b.text.trim());
    if (!editHeader.trim()) {
      setError('经历标题不能为空');
      return;
    }
    if (pickedBullets.length === 0) {
      setError('请至少勾选 1 条非空要点');
      return;
    }
    setSaving(true);
    setError('');
    try {
      let baseRevision = props.masterRevision;
      if (typeof baseRevision !== 'number') {
        const master = await request<{ revision?: number }>('/api/career/master');
        baseRevision = master?.revision ?? 0;
      }
      const headerText = editHeader.trim();
      const items = [
        {
          section: generated.section,
          group: headerText,
          kind: 'header' as const,
          text: headerText,
          provisional,
          note: provisional ? '基于公司素材生成（待核准）' : '基于公司素材生成并确认',
        },
        ...pickedBullets.map((b) => ({
          section: generated.section,
          group: headerText,
          kind: 'bullet' as const,
          text: b.text.trim(),
          provisional,
          note: b.defenseTip
            ? `素材生成 · ${b.defenseTip.slice(0, 60)}`
            : provisional
              ? '基于公司素材生成（待核准）'
              : '基于公司素材生成并确认',
        })),
      ];
      const appended = await post<{ revision: number }>('/api/career/master/append', {
        baseRevision,
        items,
      });

      // Auto-bind selected materials' linkedGroups to this new experience group
      for (const m of generated.usedMaterials) {
        const full = materials.find((item) => item.id === m.id);
        const existingGroups = full?.linkedGroups ?? [];
        if (!existingGroups.includes(headerText)) {
          await patch(`/api/career/materials/${m.id}`, {
            linkedGroups: [...existingGroups, headerText],
          }).catch(() => {});
        }
      }

      await props.onCompleted(
        `已在母简历「${generated.section}」新增经历「${headerText}」（第 ${appended.revision} 版${
          provisional ? '，待核准状态' : ''
        }，已自动绑定 ${generated.usedMaterials.length} 份素材）`,
      );
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '写入母简历失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 text-xs">
      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          {error}
        </div>
      )}

      {/* Material Picker */}
      <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
              1. 选择项目或参考素材（已选 {selectedIds.length}/6 份）
            </span>
            {topRecommendedIds.length > 0 && (
              <button
                type="button"
                disabled={generating || saving}
                onClick={() => setSelectedIds(topRecommendedIds)}
                className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200"
              >
                <Sparkles className="h-3 w-3" />
                一键选本岗推荐 Top {topRecommendedIds.length}
              </button>
            )}
          </div>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索素材标题、领域或来源…"
            className="h-7 w-56 bg-white text-xs dark:bg-zinc-950"
          />
        </div>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
          AI 会综合所选全部素材，按「需求定义 → 方案设计 → 落地验收」融合编排为 <strong>1 段完整经历</strong>（而非每份素材机械写 1 条）。
        </p>
        {matsLoading ? (
          <p className="py-2 text-zinc-500">正在加载素材库…</p>
        ) : filteredMaterials.length === 0 ? (
          <p className="py-2 text-zinc-500">暂无匹配素材，请先在「项目素材库」上传项目或参考文档。</p>
        ) : (
          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
            {filteredMaterials.slice(0, 60).map((m) => {
              const checked = selectedIds.includes(m.id);
              const badge =
                MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned;
              const rec = recMap[m.id];
              const isUnbound = m.linkedGroups.length === 0 && m.linkedFactIds.length === 0;
              return (
                <label
                  key={m.id}
                  className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-1.5 transition ${
                    checked
                      ? 'border-sky-400 bg-sky-50/70 dark:border-sky-800 dark:bg-sky-950/35'
                      : 'border-zinc-200 bg-white hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={generating || saving}
                    onChange={() => toggleMat(m.id)}
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1 py-0.2 text-[10px] ${badge.badgeClass}`}>
                        {badge.shortLabel}
                      </span>
                      {rec && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                          🎯 本岗推荐 {rec.matchScore}分
                        </span>
                      )}
                      {isUnbound && (
                        <span className="rounded bg-violet-100 px-1.5 py-0.2 text-[10px] text-violet-800 dark:bg-violet-950/60 dark:text-violet-200">
                          ✨ 未绑现有经历 · 适合新建
                        </span>
                      )}
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">{m.title}</span>
                      <span className="text-[10px] text-zinc-400">{m.sourceGroup}</span>
                    </div>
                    {rec ? (
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-emerald-700 dark:text-emerald-300">
                        {rec.reason}
                      </p>
                    ) : (
                      m.summary && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500">{m.summary}</p>
                      )
                    )}
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Config */}
      <div className="space-y-2.5 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-zinc-900 dark:text-zinc-100">2. 生成设置</span>
          <div className="flex items-center gap-1.5">
            {(['项目经历', '工作经历'] as const).map((sec) => (
              <button
                key={sec}
                type="button"
                disabled={generating || saving}
                onClick={() => setSection(sec)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                  section === sec
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                }`}
              >
                {sec}
              </button>
            ))}
            <select
              aria-label="生成要点条数"
              value={bulletCount}
              disabled={generating || saving}
              onChange={(e) => setBulletCount(Number(e.target.value))}
              className="h-6 rounded border border-zinc-200 bg-white px-1.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900"
            >
              {[2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  生成 {n} 条要点
                </option>
              ))}
            </select>
          </div>
        </div>

        <RewriteDepthSelector
          value={rewriteDepth}
          onChange={setRewriteDepth}
          disabled={generating || saving}
        />

        <div className="grid gap-2 sm:grid-cols-3">
          <div>
            <Label className="text-[11px] text-zinc-500">
              {section === '工作经历' ? '公司 / 业务线（可选）' : '项目名称（可选）'}
            </Label>
            <Input
              value={orgHint}
              onChange={(e) => setOrgHint(e.target.value)}
              placeholder={section === '工作经历' ? '留空则从素材推断' : '留空则由素材命名'}
              className="mt-1 h-7 text-xs"
            />
          </div>
          <div>
            <Label className="text-[11px] text-zinc-500">担任角色（可选）</Label>
            <Input
              value={roleHint}
              onChange={(e) => setRoleHint(e.target.value)}
              placeholder="如：AI 产品经理"
              className="mt-1 h-7 text-xs"
            />
          </div>
          <div>
            <Label className="text-[11px] text-zinc-500">时间段（可选）</Label>
            <Input
              value={periodHint}
              onChange={(e) => setPeriodHint(e.target.value)}
              placeholder="如：2025.03–2025.09"
              className="mt-1 h-7 text-xs"
            />
          </div>
        </div>

        <div>
          <Input
            value={customInstruction}
            onChange={(e) => setCustomInstruction(e.target.value)}
            placeholder="补充生成要求（可选，如：突出多 Agent 编排与异常兜底机制、贴合目标 JD 需求）"
            className="h-7 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] text-zinc-500">
            {hasModel()
              ? props.jobLabel
                ? `将结合「${props.jobLabel}」JD 要求生成（点击下方按钮才消耗额度）`
                : '将调用已配置的 AI 模型按相关性切片生成'
              : '未配置模型密钥：将使用本地规则提取素材骨架供你手动编辑'}
          </span>
          <Button
            type="button"
            size="sm"
            disabled={generating || saving || selectedIds.length === 0}
            onClick={() => void handleGenerate()}
          >
            {generating ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            )}
            {generating ? '正在抽取素材生成…' : generated ? '重新生成' : '基于所选素材生成新经历'}
          </Button>
        </div>
      </div>

      {/* Editable Result Preview */}
      {generated && (
        <div className="space-y-2.5 rounded-lg border border-sky-200 bg-sky-50/40 p-3 dark:border-sky-900 dark:bg-sky-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-sky-950 dark:text-sky-100">
              3. 核对并微调后存入（{generated.section}）
            </span>
            <span className="text-[11px] text-zinc-500">{generated.summary}</span>
          </div>

          <div>
            <Label className="text-[11px] text-zinc-600 dark:text-zinc-300">经历标题（可直接修改）</Label>
            <Input
              value={editHeader}
              onChange={(e) => setEditHeader(e.target.value)}
              className="mt-1 h-8 bg-white text-xs font-medium dark:bg-zinc-950"
            />
          </div>

          {generated.defenseTip && (
            <div className="rounded border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <span className="font-semibold">整体圆场底牌：</span>
              {generated.defenseTip}
            </div>
          )}

          <div className="space-y-2">
            {editBullets.map((b, idx) => (
              <div
                key={idx}
                className="space-y-1.5 rounded-md border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={b.checked}
                    onChange={(e) =>
                      setEditBullets((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, checked: e.target.checked } : item)),
                      )
                    }
                    className="mt-1"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <Textarea
                      rows={2}
                      value={b.text}
                      onChange={(e) =>
                        setEditBullets((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, text: e.target.value } : item)),
                        )
                      }
                      className="text-xs"
                    />
                    <div className="text-[10px] text-zinc-500">{b.reason}</div>
                    {b.elaboratedPoints.length > 0 && (
                      <div className="text-[10px] text-sky-800 dark:text-sky-300">
                        素材依据：{b.elaboratedPoints.join('；')}
                      </div>
                    )}
                    {b.defenseTip && (
                      <div className="text-[10px] text-amber-800 dark:text-amber-300">
                        圆场口径：{b.defenseTip}
                      </div>
                    )}
                    {b.riskFlags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {b.riskFlags.map((flag, fIdx) => (
                          <span
                            key={fIdx}
                            title={flag.detail}
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              flag.code === 'placeholder_unfilled'
                                ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'
                                : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200'
                            }`}
                          >
                            {flag.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={props.onClose}>
              <X className="mr-1 h-3.5 w-3.5" />
              取消
            </Button>
            {props.mode === 'draft' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  onClick={() => void saveToDraft('master_and_draft', true)}
                >
                  写入母简历（待核准）并加入本稿
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => void saveToDraft('draft_only')}
                >
                  <Check className="mr-1 h-3.5 w-3.5" />
                  {saving ? '保存中…' : '仅加入本岗位草稿'}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  onClick={() => void saveToMaster(true)}
                >
                  存入母简历（待核准变体）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => void saveToMaster(false)}
                >
                  <Check className="mr-1 h-3.5 w-3.5" />
                  {saving ? '写入中…' : '确认写入母简历'}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function MaterialExperienceModal(props: MaterialExperienceModalProps) {
  const modalKey = `${props.mode}-${props.draftId ?? 'master'}-${(props.defaultMaterialIds ?? []).join(',')}`;
  return (
    <Dialog open={props.open} onOpenChange={(next) => !next && props.onClose()}>
      <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>基于公司素材生成全新经历</DialogTitle>
        </DialogHeader>
        {props.open && <MaterialExperienceModalBody key={modalKey} {...props} />}
      </DialogContent>
    </Dialog>
  );
}
