'use client';

import { useCallback, useEffect, useState } from 'react';
import { Link } from '@/i18n/routing';
import { hasModel, modelHeaders, post, request } from '@/lib/career/client';
import type { SkillGrowthStatus, SkillGrowthView } from '@/lib/career/growth';

interface GrowthJobOption {
  jobId: string;
  company: string;
  title: string;
  latestDraftId: string | null;
}

interface GrowthDraftOption {
  id: string;
  jobId: string;
  version: number;
  company: string;
  jobTitle: string;
}

interface GrowthResponse {
  skills: SkillGrowthView[];
  discoveredCount?: number;
  jobs: GrowthJobOption[];
  drafts: GrowthDraftOption[];
}

const STATUS_BADGE: Record<SkillGrowthStatus, { label: string; cls: string }> = {
  recommended: {
    label: '建议学习',
    cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-900',
  },
  learning: {
    label: '学习中',
    cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-900',
  },
  mastered: {
    label: '已掌握并入库',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-900',
  },
};

const SOURCE_LABEL = {
  jd_gap: 'JD 高频缺口',
  interview: '面试复盘缺口',
  manual: '手动添加',
} as const;

export function GrowthPage() {
  const [data, setData] = useState<GrowthResponse | null>(null);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [includeDiscovered, setIncludeDiscovered] = useState(true);
  const [manualSkill, setManualSkill] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Import dialog state
  const [importTarget, setImportTarget] = useState<SkillGrowthView | null>(null);
  const [importSection, setImportSection] = useState<'项目经历' | '专业技能' | '工作经历'>('项目经历');
  const [importDelivery, setImportDelivery] = useState<'prototype' | 'pilot' | 'live'>('prototype');
  const [importText, setImportText] = useState('');

  // Apply-to-drafts modal state
  const [applyTarget, setApplyTarget] = useState<SkillGrowthView | null>(null);
  const [selectedDraftIds, setSelectedDraftIds] = useState<string[]>([]);
  const [applyResults, setApplyResults] = useState<Array<{ draftId: string; proposalCount: number; note: string }>>([]);
  const [highlightedSkillId, setHighlightedSkillId] = useState<string | null>(null);

  const load = useCallback(async (jobFilter?: string[], withDiscovered = true) => {
    try {
      const params = new URLSearchParams();
      if (jobFilter && jobFilter.length > 0) params.set('jobIds', jobFilter.join(','));
      if (!withDiscovered) params.set('includeDiscovered', '0');
      const query = params.toString() ? `?${params.toString()}` : '';
      const res = await request<GrowthResponse>(`/api/career/growth${query}`);
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载技能成长清单失败');
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const skillId = sp.get('skill');
    if (skillId) setHighlightedSkillId(skillId);
  }, []);

  useEffect(() => {
    void load(selectedJobIds, includeDiscovered);
  }, [load, selectedJobIds, includeDiscovered]);

  useEffect(() => {
    if (!highlightedSkillId || !data?.skills?.length) return;
    const exists = data.skills.some((s) => s.id === highlightedSkillId);
    if (!exists) return;
    const timer = setTimeout(() => {
      const el = document.querySelector(`[data-skill-id="${highlightedSkillId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
    return () => clearTimeout(timer);
  }, [highlightedSkillId, data?.skills]);

  function toggleJobFilter(jobId: string) {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId],
    );
  }

  async function addManualSkill() {
    const clean = manualSkill.trim();
    if (!clean) return;
    setBusyKey('add-manual');
    setError(null);
    setNotice(null);
    try {
      await post('/api/career/growth', {
        skillName: clean,
        sourceType: 'manual',
        targetJobIds: selectedJobIds,
        status: 'learning',
      });
      setManualSkill('');
      setNotice(`已添加「${clean}」到技能成长清单`);
      await load(selectedJobIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加技能失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function generatePlan(skill: SkillGrowthView) {
    if (!hasModel()) {
      setError('请先在右上角「设置」中配置模型密钥，才能生成 AI 学习建议。');
      return;
    }
    setBusyKey(`plan:${skill.skillName}`);
    setError(null);
    setNotice(null);
    try {
      await post(
        '/api/career/growth',
        {
          id: skill.id,
          skillName: skill.skillName,
          sourceType: skill.sourceType,
          targetJobIds: skill.targetJobIds,
          status: skill.status === 'recommended' ? 'learning' : skill.status,
          generatePlan: true,
        },
        modelHeaders(),
      );
      setNotice(`已为「${skill.skillName}」生成针对性学习建议与实战 Demo 方向`);
      await load(selectedJobIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成学习建议失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function setStatus(skill: SkillGrowthView, status: SkillGrowthStatus) {
    setBusyKey(`status:${skill.skillName}`);
    setError(null);
    try {
      await post('/api/career/growth', {
        id: skill.id,
        skillName: skill.skillName,
        sourceType: skill.sourceType,
        targetJobIds: skill.targetJobIds,
        status,
      });
      await load(selectedJobIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新学习状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function submitImport() {
    if (!importTarget) return;
    setBusyKey('import-skill');
    setError(null);
    setNotice(null);
    try {
      const idOrKey = importTarget.id ?? encodeURIComponent(importTarget.skillName);
      const res = await post<{ skillId: string; skillName: string; masterRevision: number }>(
        `/api/career/growth/${idOrKey}/import`,
        {
          skillName: importTarget.skillName,
          text: importText,
          section: importSection,
          delivery: importDelivery,
        },
      );
      setNotice(
        `已将「${res.skillName}」的学习成果写入母简历（版本 v${res.masterRevision}），接下来可以一键让 AI 融合更新目标岗位简历。`,
      );
      const completedSkill = { ...importTarget, id: res.skillId, status: 'mastered' as const, notes: importText };
      setImportTarget(null);
      setImportText('');
      await load(selectedJobIds);
      // Offer immediate step to fuse into target drafts
      setApplyTarget(completedSkill);
      const matchingDrafts = (data?.drafts ?? [])
        .filter((d) => completedSkill.targetJobIds.length === 0 || completedSkill.targetJobIds.includes(d.jobId))
        .map((d) => d.id);
      setSelectedDraftIds(matchingDrafts.slice(0, 3));
      setApplyResults([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入学习成果失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function runApplyToDrafts() {
    if (!applyTarget || selectedDraftIds.length === 0) return;
    if (!applyTarget.id) {
      setError('请先点击「我学会了 / 导入成果」将学习结果写入母简历，再联动更新岗位草稿。');
      return;
    }
    setBusyKey('apply-drafts');
    setError(null);
    setNotice(null);
    try {
      const res = await post<{
        skillName: string;
        results: Array<{ draftId: string; proposalCount: number; note: string }>;
      }>(
        `/api/career/growth/${applyTarget.id}/apply`,
        {
          draftIds: selectedDraftIds,
          learnedText: applyTarget.notes || undefined,
        },
        modelHeaders(),
      );
      setApplyResults(res.results);
      const total = res.results.reduce((acc, item) => acc + item.proposalCount, 0);
      setNotice(
        `已向 ${res.results.length} 个岗位草稿生成共 ${total} 条 AI 融合改写提案卡片（含跨时间线红牌提醒，等待你在工作台逐条确认）。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 联动更新岗位草稿失败');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">技能成长闭环</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            汇总目标岗位 JD 与面试复盘暴露的短板，按岗位命中率推荐最值得先学的技能；学完导入成果后，AI 可生成包括过往经历融合在内的改写提案供你把关。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/career/materials"
            className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground hover:bg-accent"
          >
            方向与公司素材池 →
          </Link>
          <Link
            href="/career/applications"
            className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground hover:bg-accent"
          >
            查看投递台账 →
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Job filter + manual add bar */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-sm font-medium text-foreground">按目标岗位聚焦分析缺口</div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground">
              <input
                type="checkbox"
                checked={includeDiscovered}
                onChange={(e) => setIncludeDiscovered(e.target.checked)}
              />
              <span>合并「岗位发现」池中的候选岗位一起分析缺口</span>
              {includeDiscovered && (data?.discoveredCount ?? 0) > 0 && (
                <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[11px] text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                  已纳入 {data?.discoveredCount} 个发现岗位
                </span>
              )}
            </label>
          </div>
          {selectedJobIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedJobIds([])}
              className="text-xs text-muted-foreground underline hover:text-foreground"
            >
              清空筛选（查看全部岗位）
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {(data?.jobs ?? []).length === 0 ? (
            <span className="text-xs text-muted-foreground">暂无目标岗位，可以先在「岗位版本」新建岗位导入 JD 或在下方手动添加你想学的技能。</span>
          ) : (
            (data?.jobs ?? []).map((job) => {
              const checked = selectedJobIds.includes(job.jobId);
              return (
                <button
                  key={job.jobId}
                  type="button"
                  onClick={() => toggleJobFilter(job.jobId)}
                  className={`rounded-full border px-3 py-1 text-xs transition ${
                    checked
                      ? 'border-brand bg-brand text-brand-foreground'
                      : 'border-border bg-muted/50 text-foreground hover:bg-accent'
                  }`}
                >
                  {job.company} · {job.title}
                </button>
              );
            })
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <input
            type="text"
            value={manualSkill}
            onChange={(e) => setManualSkill(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void addManualSkill();
            }}
            placeholder="或者手动添加一项想学的技能 / 工具，例如：Dify 工作流、PyTorch、SQL 窗口函数…"
            className="min-w-[260px] flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
          <button
            type="button"
            disabled={busyKey === 'add-manual' || !manualSkill.trim()}
            onClick={() => void addManualSkill()}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
          >
            加入学习清单
          </button>
        </div>
      </div>

      {/* Skill recommendation list */}
      {(data?.skills ?? []).length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">
          当前母简历与所选岗位之间暂未发现明显技能缺口，你也可以在上方手动输入想学的新技能。
        </div>
      ) : (
        <div className="space-y-3">
          {(data?.skills ?? []).map((skill) => {
            const badge = STATUS_BADGE[skill.status];
            const isHighlighted = Boolean(highlightedSkillId && skill.id === highlightedSkillId);
            return (
              <div
                key={`${skill.id ?? 'gap'}:${skill.skillName}`}
                data-skill-id={skill.id ?? undefined}
                className={`rounded-xl border p-4 text-card-foreground transition ${
                  isHighlighted
                    ? 'border-brand bg-brand-muted/20 ring-2 ring-brand/40 shadow-sm'
                    : 'border-border bg-card'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      {isHighlighted && (
                        <span className="rounded bg-brand px-2 py-0.5 text-[10px] font-medium text-brand-foreground">
                          来自素材库定位
                        </span>
                      )}
                      <h2 className="text-base font-semibold text-foreground">{skill.skillName}</h2>
                      <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                        {SOURCE_LABEL[skill.sourceType]}
                      </span>
                      {skill.jobFrequency > 0 && (
                        <span className="text-xs text-muted-foreground">
                          命中 {skill.jobFrequency} 个岗位
                          {skill.mandatoryHits > 0 ? `（含 ${skill.mandatoryHits} 条硬性要求）` : ''}
                          {skill.interviewHits > 0 ? ` · 面试被问 ${skill.interviewHits} 次` : ''}
                        </span>
                      )}
                    </div>
                    {skill.targetJobLabels.length > 0 && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        关联岗位：{skill.targetJobLabels.join('、')}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey === `plan:${skill.skillName}`}
                      onClick={() => void generatePlan(skill)}
                      className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {busyKey === `plan:${skill.skillName}` ? '生成中…' : '生成 AI 学习建议'}
                    </button>
                    {skill.status !== 'learning' && skill.status !== 'mastered' && (
                      <button
                        type="button"
                        onClick={() => void setStatus(skill, 'learning')}
                        className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs text-sky-700 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-300"
                      >
                        标记学习中
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setImportTarget(skill);
                        setImportText(
                          skill.notes ||
                            `完成「${skill.skillName}」实战练习，搭建可验证原型并梳理对应场景方案。`,
                        );
                      }}
                      className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
                    >
                      我学会了 / 导入成果
                    </button>
                    {skill.status === 'mastered' && skill.id && (
                      <button
                        type="button"
                        onClick={() => {
                          setApplyTarget(skill);
                          const defaults = (data?.drafts ?? [])
                            .filter(
                              (d) =>
                                skill.targetJobIds.length === 0 || skill.targetJobIds.includes(d.jobId),
                            )
                            .map((d) => d.id);
                          setSelectedDraftIds(defaults.slice(0, 3));
                          setApplyResults([]);
                        }}
                        className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                      >
                        AI 联动更新目标简历
                      </button>
                    )}
                  </div>
                </div>

                {skill.learningPlan && (
                  <div className="mt-3 whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed text-foreground">
                    {skill.learningPlan}
                  </div>
                )}

                {skill.notes && (
                  <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                    已入库成果：{skill.notes}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Import learned skill modal */}
      {importTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <div>
              <h3 className="text-base font-semibold text-foreground">
                导入「{importTarget.skillName}」学习成果到母简历
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                写入母简历并标记为「已核对本人事实」；你可以据实选择交付状态（原型验证 / 试点 / 已上线）。
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">写入母简历板块</label>
                <select
                  value={importSection}
                  onChange={(e) => setImportSection(e.target.value as '项目经历' | '专业技能' | '工作经历')}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                >
                  <option value="项目经历">项目经历（推荐写实战 Demo）</option>
                  <option value="专业技能">专业技能</option>
                  <option value="工作经历">工作经历</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">当前真实进度</label>
                <select
                  value={importDelivery}
                  onChange={(e) => setImportDelivery(e.target.value as 'prototype' | 'pilot' | 'live')}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                >
                  <option value="prototype">原型 / 个人 Demo 验证</option>
                  <option value="pilot">小范围试点 / 内部评测</option>
                  <option value="live">正式上线应用</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">你实际做了什么、达到了什么可验证效果</label>
              <textarea
                rows={4}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="例如：独立搭建基于 LangGraph 的客服工单分类原型，接入 3 个业务工具节点并完成 50 条样本测试…"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportTarget(null)}
                className="rounded-lg border border-border bg-background px-3.5 py-2 text-sm text-foreground hover:bg-accent"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === 'import-skill' || !importText.trim()}
                onClick={() => void submitImport()}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'import-skill' ? '正在写入母简历…' : '确认写入母简历'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Apply learned skill to target drafts modal */}
      {applyTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <div>
              <h3 className="text-base font-semibold text-foreground">
                AI 联动更新目标岗位简历 · {applyTarget.skillName}
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                AI 会对照所选岗位 JD 生成改写提案卡片（包含技能与过往履历融合建议）；凡涉及把新技能融入过往时间段经历的提案，都会挂上红色风险提醒牌，需你逐条确认才会进入正文。
              </p>
            </div>

            <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-border p-3">
              {(data?.drafts ?? []).length === 0 ? (
                <div className="text-xs text-muted-foreground">还没有岗位草稿，请先在「岗位版本」生成草稿后再联动更新。</div>
              ) : (
                (data?.drafts ?? []).map((draft) => {
                  const checked = selectedDraftIds.includes(draft.id);
                  return (
                    <label
                      key={draft.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm text-foreground hover:bg-accent"
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedDraftIds((prev) => [...prev, draft.id]);
                            } else {
                              setSelectedDraftIds((prev) => prev.filter((id) => id !== draft.id));
                            }
                          }}
                        />
                        <span>
                          {draft.company} · {draft.jobTitle}（草稿 v{draft.version}）
                        </span>
                      </span>
                      <Link
                        href={`/career/jobs/${draft.id}`}
                        className="text-xs text-muted-foreground underline hover:text-foreground"
                      >
                        打开
                      </Link>
                    </label>
                  );
                })
              )}
            </div>

            {applyResults.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
                <div className="font-medium">已生成提案卡片，请点下方链接进入对应工作台逐条确认：</div>
                {applyResults.map((r) => {
                  const draft = data?.drafts.find((d) => d.id === r.draftId);
                  return (
                    <div key={r.draftId} className="flex items-center justify-between gap-2">
                      <span>
                        {draft ? `${draft.company} · ${draft.jobTitle}` : r.draftId}：{r.note}
                      </span>
                      <Link
                        href={`/career/jobs/${r.draftId}`}
                        className="font-medium underline"
                      >
                        去工作台确认 →
                      </Link>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setApplyTarget(null)}
                className="rounded-lg border border-border bg-background px-3.5 py-2 text-sm text-foreground hover:bg-accent"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={busyKey === 'apply-drafts' || selectedDraftIds.length === 0}
                onClick={() => void runApplyToDrafts()}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'apply-drafts' ? '正在生成融合提案…' : `生成提案（已选 ${selectedDraftIds.length} 份）`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
