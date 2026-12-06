'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Link } from '@/i18n/routing';
import { InternalizeToMasterModal } from './internalize-modal';
import { emitSummaryRefresh } from './use-dirty-guard';
import { CardListSkeleton } from './workbench-skeletons';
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

  const [modalSkill, setModalSkill] = useState<SkillGrowthView | null>(null);
  const [recentApplyResults, setRecentApplyResults] = useState<
    Array<{ draftId: string; proposalCount: number; note?: string }>
  >([]);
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
    const onRefresh = () => {
      void load(selectedJobIds, includeDiscovered);
    };
    window.addEventListener('cw:summary-refresh', onRefresh);
    return () => window.removeEventListener('cw:summary-refresh', onRefresh);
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
      toast.success(`已添加「${clean}」到技能成长清单`);
      await load(selectedJobIds, includeDiscovered);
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
      toast.success(`已为「${skill.skillName}」生成学习建议`);
      await load(selectedJobIds, includeDiscovered);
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
      await load(selectedJobIds, includeDiscovered);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新学习状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  if (data === null) {
    return <CardListSkeleton count={4} />;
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
      {recentApplyResults.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          <div className="flex items-center justify-between gap-2 font-medium">
            <span>刚生成的融合改写提案已就绪，点击可直达对应岗位工作台审阅确认：</span>
            <button
              type="button"
              onClick={() => setRecentApplyResults([])}
              className="text-[11px] text-emerald-700 underline dark:text-emerald-300"
            >
              收起
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {recentApplyResults.map((r) => {
              const linkedDraft = data?.drafts.find((d) => d.id === r.draftId);
              return (
                <Link
                  key={r.draftId}
                  href={`/career/jobs/${r.draftId}`}
                  className="rounded-md border border-emerald-300 bg-background px-2.5 py-1 font-medium text-emerald-900 hover:bg-emerald-100 dark:border-emerald-800 dark:text-emerald-200"
                >
                  {linkedDraft ? `${linkedDraft.company} · ${linkedDraft.jobTitle}` : r.draftId}：去工作台确认 →
                </Link>
              );
            })}
          </div>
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
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>关联岗位：{skill.targetJobLabels.join('、')}</span>
                        {(data?.drafts ?? [])
                          .filter((draft) => skill.targetJobIds.includes(draft.jobId))
                          .slice(0, 3)
                          .map((draft) => (
                            <Link
                              key={draft.id}
                              href={`/career/jobs/${draft.id}`}
                              className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-foreground hover:bg-accent"
                            >
                              {draft.company} · v{draft.version} →
                            </Link>
                          ))}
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
                      onClick={() => setModalSkill(skill)}
                      className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
                    >
                      我学会了 / 导入并联动改稿
                    </button>
                    {skill.status === 'mastered' && skill.id && (
                      <button
                        type="button"
                        onClick={() => setModalSkill(skill)}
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

      <InternalizeToMasterModal
        open={Boolean(modalSkill)}
        mode="skill"
        skill={modalSkill}
        drafts={data?.drafts ?? []}
        onClose={() => setModalSkill(null)}
        onCompleted={async (info) => {
          emitSummaryRefresh();
          setRecentApplyResults(info.applyResults);
          await load(selectedJobIds, includeDiscovered);
          const proposalTotal = info.applyResults.reduce((acc, r) => acc + r.proposalCount, 0);
          setNotice(
            info.applyResults.length > 0
              ? `已将「${modalSkill?.skillName ?? '技能'}」写入母简历并向 ${info.applyResults.length} 份岗位草稿生成 ${proposalTotal} 条融合提案。`
              : `已将「${modalSkill?.skillName ?? '技能'}」学习成果写入母简历（v${info.masterRevision ?? '?'}）。`,
          );
        }}
      />
    </div>
  );
}
