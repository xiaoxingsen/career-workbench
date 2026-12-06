'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Link } from '@/i18n/routing';
import { hasModel, modelHeaders, post } from '@/lib/career/client';
import type { SkillGrowthView } from '@/lib/career/growth';
import {
  MATERIAL_POSITIONING_META,
  type MaterialPositioning,
  type ReferenceMaterialView,
} from '@/lib/career/materials-types';
import { emitSummaryRefresh } from './use-dirty-guard';

export interface InternalizeDraftOption {
  id: string;
  jobId: string;
  version: number;
  company: string;
  jobTitle: string;
}

interface InternalizeToMasterModalProps {
  open: boolean;
  mode: 'material' | 'skill';
  material?: ReferenceMaterialView | null;
  skill?: SkillGrowthView | null;
  drafts: InternalizeDraftOption[];
  defaultDraftIds?: string[];
  onClose: () => void;
  onCompleted?: (info: { masterRevision?: number; applyResults: Array<{ draftId: string; proposalCount: number; note?: string }> }) => void | Promise<void>;
}

function buildFramedText(raw: string, positioning: Exclude<MaterialPositioning, 'unassigned'>): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (positioning === 'domain_study' && !/专题|研究|调研|拆解/.test(trimmed)) {
    return `【业务专题研究】${trimmed}`;
  }
  if (positioning === 'portfolio_case' && !/方案|原型|作品集|规划/.test(trimmed)) {
    return `【产品方案作品集】${trimmed}`;
  }
  return trimmed;
}

export function InternalizeToMasterModal({
  open,
  mode,
  material,
  skill,
  drafts,
  defaultDraftIds = [],
  onClose,
  onCompleted,
}: InternalizeToMasterModalProps) {
  const [positioning, setPositioning] = useState<Exclude<MaterialPositioning, 'unassigned'>>('domain_study');
  const [section, setSection] = useState<'项目经历' | '工作经历' | '专业技能'>('项目经历');
  const [delivery, setDelivery] = useState<'prototype' | 'pilot' | 'live'>('prototype');
  const [group, setGroup] = useState('');
  const [text, setText] = useState('');
  const [selectedDraftIds, setSelectedDraftIds] = useState<string[]>([]);
  const [skipMasterWrite, setSkipMasterWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyResults, setApplyResults] = useState<Array<{ draftId: string; proposalCount: number; note?: string }>>([]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setApplyResults([]);
    if (mode === 'material' && material) {
      const defPos =
        material.positioning && material.positioning !== 'unassigned'
          ? material.positioning
          : 'domain_study';
      setPositioning(defPos);
      const meta = MATERIAL_POSITIONING_META[defPos];
      setSection(meta.defaultSection);
      setDelivery(meta.defaultDelivery);
      setGroup(`${material.title.slice(0, 28)}（${meta.label}）`);
      setText(material.learningNotes || material.summary || '');
      setSelectedDraftIds(defaultDraftIds);
      setSkipMasterWrite(false);
    } else if (mode === 'skill' && skill) {
      const alreadyMastered = skill.status === 'mastered' && Boolean(skill.id);
      setPositioning('portfolio_case');
      setSection('项目经历');
      setDelivery('prototype');
      setGroup(`${skill.skillName} 实战记录`);
      setText(
        skill.notes ||
          `完成「${skill.skillName}」实战练习，搭建可验证原型并梳理对应场景方案。`,
      );
      const matching = drafts
        .filter((d) => skill.targetJobIds.length === 0 || skill.targetJobIds.includes(d.jobId))
        .map((d) => d.id);
      setSelectedDraftIds(defaultDraftIds.length > 0 ? defaultDraftIds : matching.slice(0, 3));
      setSkipMasterWrite(alreadyMastered);
    }
  }, [open, mode, material, skill, drafts, defaultDraftIds]);

  const titleLabel = useMemo(() => {
    if (mode === 'material') return material?.title ?? '';
    return skill?.skillName ?? '';
  }, [mode, material, skill]);

  if (!open) return null;

  async function handleSubmit() {
    if (mode === 'material' && !material) return;
    if (mode === 'skill' && !skill) return;
    if (!skipMasterWrite && !text.trim()) {
      setError('请填写内化后的简历要点或学习成果描述');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      let masterRevision: number | undefined;
      let results: Array<{ draftId: string; proposalCount: number; note?: string }> = [];

      if (mode === 'material' && material) {
        const res = await post<{
          masterRevision: number;
          applyResults: Array<{ draftId: string; proposalCount: number }>;
        }>(
          `/api/career/materials/${material.id}/internalize`,
          {
            text: text.trim(),
            positioning,
            section,
            group: group.trim() || undefined,
            delivery,
            applyDraftIds: selectedDraftIds,
          },
          selectedDraftIds.length > 0 && hasModel() ? modelHeaders() : undefined,
        );
        masterRevision = res.masterRevision;
        results = res.applyResults ?? [];
      } else if (mode === 'skill' && skill) {
        let targetSkillId = skill.id;
        const framed = buildFramedText(text, positioning);
        if (!skipMasterWrite || !targetSkillId) {
          const idOrKey = skill.id ?? encodeURIComponent(skill.skillName);
          const imported = await post<{ skillId: string; skillName: string; masterRevision: number }>(
            `/api/career/growth/${idOrKey}/import`,
            {
              skillName: skill.skillName,
              text: framed,
              section,
              group: group.trim() || undefined,
              delivery,
            },
          );
          targetSkillId = imported.skillId;
          masterRevision = imported.masterRevision;
        }
        if (selectedDraftIds.length > 0 && targetSkillId) {
          const applied = await post<{
            results: Array<{ draftId: string; proposalCount: number; note: string }>;
          }>(
            `/api/career/growth/${targetSkillId}/apply`,
            {
              draftIds: selectedDraftIds,
              learnedText: framed || skill.notes || undefined,
            },
            hasModel() ? modelHeaders() : undefined,
          );
          results = applied.results ?? [];
        }
      }

      setApplyResults(results);
      emitSummaryRefresh();

      const proposalTotal = results.reduce((acc, r) => acc + r.proposalCount, 0);
      if (results.length > 0) {
        toast.success(
          `${masterRevision ? `已写入母简历 v${masterRevision} 并` : '已'}向 ${results.length} 份岗位草稿生成 ${proposalTotal} 条融合提案`,
        );
      } else {
        toast.success(masterRevision ? `已写入母简历 v${masterRevision}（同步重算发现池）` : '已完成操作');
      }

      await onCompleted?.({ masterRevision, applyResults: results });
      if (results.length === 0) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  const canApplyOnly = mode === 'skill' && skill?.status === 'mastered' && Boolean(skill.id);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
      <div className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-foreground">
              {mode === 'material' ? '内化素材写入母简历并联动草稿' : `导入「${titleLabel}」成果并联动目标简历`}
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {mode === 'material'
                ? `素材：${titleLabel}（严格区分专题拆解、作品集与本人经历，杜绝越界虚构）`
                : '一站式完成「写入母简历（同步重算发现池）→ 为所选岗位草稿生成融合改写提案」'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            关闭
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
            {error}
          </div>
        )}

        {canApplyOnly && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs dark:border-emerald-900 dark:bg-emerald-950/30">
            <label className="flex cursor-pointer items-center gap-1.5 font-medium text-emerald-900 dark:text-emerald-200">
              <input
                type="radio"
                checked={skipMasterWrite}
                onChange={() => setSkipMasterWrite(true)}
              />
              仅将已有成果联动生成岗位提案（不重复写母简历）
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
              <input
                type="radio"
                checked={!skipMasterWrite}
                onChange={() => setSkipMasterWrite(false)}
              />
              追加新成果到母简历并联动提案
            </label>
          </div>
        )}

        {!skipMasterWrite && (
          <>
            <div className="space-y-2">
              <div className="text-xs font-medium text-foreground">
                1. 选择真实定位（决定表达边界与前缀口径）
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  Object.keys(MATERIAL_POSITIONING_META) as Array<
                    Exclude<MaterialPositioning, 'unassigned'>
                  >
                ).map((key) => {
                  const meta = MATERIAL_POSITIONING_META[key];
                  const active = positioning === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setPositioning(key);
                        setSection(meta.defaultSection);
                        setDelivery(meta.defaultDelivery);
                      }}
                      className={`rounded-lg border p-2.5 text-left transition ${
                        active
                          ? 'border-brand bg-accent/60 ring-1 ring-brand/40'
                          : 'border-border bg-background hover:bg-accent/30'
                      }`}
                    >
                      <div className="text-xs font-medium text-foreground">{meta.label}</div>
                      <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                        {meta.hint}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">写入母简历板块</label>
                <select
                  value={section}
                  onChange={(e) => setSection(e.target.value as '项目经历' | '工作经历' | '专业技能')}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                >
                  <option value="项目经历">项目经历</option>
                  <option value="工作经历">工作经历</option>
                  <option value="专业技能">专业技能</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">交付状态</label>
                <select
                  value={delivery}
                  onChange={(e) => setDelivery(e.target.value as 'prototype' | 'pilot' | 'live')}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                >
                  <option value="prototype">原型 / 个人 Demo 验证</option>
                  <option value="pilot">小范围试点 / 内部评测</option>
                  <option value="live">正式上线应用</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">所属分组标题</label>
                <input
                  type="text"
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  placeholder="项目或经历分组名称"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">
                2. 真实行动、交付物与边界描述（将标记为已确认写入母简历）
              </label>
              <textarea
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="例如：独立搭建基于 LangGraph 的客服工单分类原型，接入 3 个业务工具节点并完成 50 条样本测试…"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </div>
          </>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-medium text-foreground">
            <span>
              {skipMasterWrite ? '选择要生成融合提案的目标岗位草稿' : '3. 可选：同时为目标岗位草稿生成 AI 融合提案'}
            </span>
            <span className="text-[11px] text-muted-foreground">已选 {selectedDraftIds.length} 份</span>
          </div>
          <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-border p-2.5">
            {drafts.length === 0 ? (
              <div className="text-xs text-muted-foreground">
                暂无岗位草稿；可先仅写入母简历，之后在「岗位发现 / 岗位版本」生成草稿时自动生效。
              </div>
            ) : (
              drafts.map((d) => {
                const checked = selectedDraftIds.includes(d.id);
                return (
                  <label
                    key={d.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs text-foreground hover:bg-accent"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setSelectedDraftIds((prev) =>
                            e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id),
                          );
                        }}
                      />
                      <span>
                        {d.company} · {d.jobTitle}（草稿 v{d.version}）
                      </span>
                    </span>
                    <Link
                      href={`/career/jobs/${d.id}`}
                      className="text-[11px] text-muted-foreground underline hover:text-foreground"
                    >
                      打开
                    </Link>
                  </label>
                );
              })
            )}
          </div>
        </div>

        {applyResults.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
            <div className="font-medium">已生成提案卡片，可直接前往对应精修工作台审阅确认：</div>
            {applyResults.map((r) => {
              const d = drafts.find((item) => item.id === r.draftId);
              return (
                <div key={r.draftId} className="flex items-center justify-between gap-2">
                  <span>
                    {d ? `${d.company} · ${d.jobTitle}` : r.draftId}：生成 {r.proposalCount} 条建议
                    {r.note ? `（${r.note}）` : ''}
                  </span>
                  <Link href={`/career/jobs/${r.draftId}`} className="font-medium underline">
                    去工作台确认 →
                  </Link>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border bg-background px-3.5 py-2 text-xs text-foreground hover:bg-accent"
          >
            {applyResults.length > 0 ? '完成并关闭' : '取消'}
          </button>
          <button
            type="button"
            disabled={busy || (!skipMasterWrite && !text.trim()) || (skipMasterWrite && selectedDraftIds.length === 0)}
            onClick={() => void handleSubmit()}
            className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
          >
            {busy
              ? '处理中…'
              : skipMasterWrite
                ? `生成融合提案（${selectedDraftIds.length} 份）`
                : selectedDraftIds.length > 0
                  ? `写入母简历并联动 ${selectedDraftIds.length} 份草稿`
                  : '确认写入母简历'}
          </button>
        </div>
      </div>
    </div>
  );
}
