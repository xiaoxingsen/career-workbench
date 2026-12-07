'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Notice } from './notice';
import { InterviewStarter } from './draft-editor';
import { QuickApplyModal } from './quick-apply-modal';
import { CardListSkeleton } from './workbench-skeletons';
import { downloadFinal, formatTime, request } from '@/lib/career/client';
import type { Draft, FinalRecord, Job } from '@/lib/career/types';

type JobStageFilter = 'all' | 'undrafted' | 'drafting' | 'finalized';

/** 岗位版本: job-grouped overview of saved jobs, drafts, and finalized exports. */
export function JobsPage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [finals, setFinals] = useState<FinalRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [stageFilter, setStageFilter] = useState<JobStageFilter>('all');
  const [openedFinalId, setOpenedFinalId] = useState<string | null>(null);
  const [applyTarget, setApplyTarget] = useState<{
    jobId: string;
    company: string;
    title: string;
    finals: Array<{ id: string; version: number }>;
    defaultFinalId: string;
  } | null>(null);

  useEffect(() => {
    Promise.all([
      request<Job[]>('/api/career/jobs'),
      request<Draft[]>('/api/career/drafts'),
      request<FinalRecord[]>('/api/career/finals'),
    ])
      .then(([jobList, draftList, finalList]) => {
        setJobs(jobList);
        setDrafts(draftList);
        setFinals(finalList);
      })
      .catch((err) => setError(err instanceof Error ? err.message : '读取失败'))
      .finally(() => setLoaded(true));
  }, []);

  const groupedJobs = useMemo(() => {
    const draftsByJob = new Map<string, Draft[]>();
    for (const d of drafts) {
      const list = draftsByJob.get(d.jobId) ?? [];
      list.push(d);
      draftsByJob.set(d.jobId, list);
    }

    const finalsByJob = new Map<string, FinalRecord[]>();
    const finalsByDraft = new Map<string, FinalRecord[]>();
    for (const f of finals) {
      const jobList = finalsByJob.get(f.jobId) ?? [];
      jobList.push(f);
      finalsByJob.set(f.jobId, jobList);

      const draftList = finalsByDraft.get(f.draftId) ?? [];
      draftList.push(f);
      finalsByDraft.set(f.draftId, draftList);
    }

    const entries = jobs.map((job) => {
      const jobDrafts = (draftsByJob.get(job.id) ?? []).sort((a, b) => b.version - a.version);
      const jobFinals = (finalsByJob.get(job.id) ?? []).sort((a, b) => b.version - a.version);
      const stage: Exclude<JobStageFilter, 'all'> =
        jobFinals.length > 0 ? 'finalized' : jobDrafts.length > 0 ? 'drafting' : 'undrafted';
      return { job, jobDrafts, jobFinals, finalsByDraft, stage };
    });

    // Include any orphan drafts/finals whose parent job might not appear in /jobs
    const knownJobIds = new Set(jobs.map((j) => j.id));
    for (const [jobId, orphanDrafts] of draftsByJob) {
      if (knownJobIds.has(jobId)) continue;
      const first = orphanDrafts[0];
      const orphanFinals = finalsByJob.get(jobId) ?? [];
      const syntheticJob: Job = {
        id: jobId,
        company: first.company,
        title: first.jobTitle,
        jd: '',
        requirements: [],
        research: { status: 'skipped', message: '', background: '', sources: [], candidates: [] },
        link: '',
        createdAt: first.updatedAt,
        updatedAt: first.updatedAt,
      };
      entries.push({
        job: syntheticJob,
        jobDrafts: orphanDrafts.sort((a, b) => b.version - a.version),
        jobFinals: orphanFinals.sort((a, b) => b.version - a.version),
        finalsByDraft,
        stage: orphanFinals.length > 0 ? 'finalized' : 'drafting',
      });
    }

    return entries.sort(
      (a, b) => new Date(b.job.updatedAt).getTime() - new Date(a.job.updatedAt).getTime(),
    );
  }, [jobs, drafts, finals]);

  const counts = useMemo(() => {
    return {
      all: groupedJobs.length,
      undrafted: groupedJobs.filter((g) => g.stage === 'undrafted').length,
      drafting: groupedJobs.filter((g) => g.stage === 'drafting').length,
      finalized: groupedJobs.filter((g) => g.stage === 'finalized').length,
    };
  }, [groupedJobs]);

  const shownJobs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return groupedJobs.filter((entry) => {
      if (stageFilter !== 'all' && entry.stage !== stageFilter) return false;
      if (needle && !`${entry.job.company} ${entry.job.title}`.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    });
  }, [groupedJobs, query, stageFilter]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">定制简历（岗位版本）</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            按目标岗位一对一定制简历并保留历史定稿；每次定稿都会冻结内容与 PDF/Word 文件。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="w-60"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="按公司或岗位查找"
          />
          <Button variant="outline" asChild>
            <Link href="/career/discover">去搜岗筛选</Link>
          </Button>
          <Button asChild className="bg-brand text-brand-foreground hover:bg-brand-hover">
            <Link href="/career/new">
              <Plus className="mr-1 h-4 w-4" />
              粘贴岗位 JD 定制简历
            </Link>
          </Button>
        </div>
      </div>

      {/* Stage Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['all', `全部岗位 (${counts.all})`],
            ['finalized', `已定稿 (${counts.finalized})`],
            ['drafting', `草稿精修中 (${counts.drafting})`],
            ['undrafted', `待生成草稿 (${counts.undrafted})`],
          ] as Array<[JobStageFilter, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setStageFilter(key)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              stageFilter === key
                ? 'border-brand bg-brand text-brand-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      {!loaded && <CardListSkeleton count={3} />}

      {loaded && groupedJobs.length === 0 && (
        <div className="rounded-xl border-2 border-dashed border-border bg-card px-6 py-10 text-center text-muted-foreground">
          还没有保存过目标岗位或定制草稿。
          <Link href="/career/new" className="ml-1.5 font-medium text-sky-700 underline-offset-2 hover:underline dark:text-sky-300">
            粘贴岗位 JD 立即定制简历
          </Link>
          {' · '}
          <Link href="/career/discover" className="font-medium text-sky-700 underline-offset-2 hover:underline dark:text-sky-300">
            或前往搜岗筛选导入
          </Link>
        </div>
      )}

      {loaded && groupedJobs.length > 0 && shownJobs.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-card px-6 py-8 text-center text-sm text-muted-foreground">
          当前筛选条件下没有匹配的岗位。
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setStageFilter('all');
            }}
            className="ml-2 font-medium text-foreground underline"
          >
            清空筛选
          </button>
        </div>
      )}

      {shownJobs.length > 0 && (
        <section className="space-y-3">
          {shownJobs.map(({ job, jobDrafts, jobFinals, finalsByDraft, stage }) => {
            const latestDraft = jobDrafts[0];
            return (
              <div
                key={job.id}
                className="space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs"
              >
                {/* Job Header */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-foreground">{job.company}</span>
                      <span className="text-muted-foreground">·</span>
                      <span className="text-base font-medium text-foreground">{job.title}</span>
                      {stage === 'finalized' ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                          已定稿 {jobFinals.length} 版
                        </span>
                      ) : stage === 'drafting' ? (
                        <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                          草稿精修中 ({jobDrafts.length} 版)
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          待生成简历
                        </span>
                      )}
                      {(job.jdRevisions?.length ?? 1) > 1 && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          JD v{job.jdRevisions?.length}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {job.requirements?.length ?? 0} 条 JD 要求 · 最近更新 {formatTime(job.updatedAt)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {latestDraft ? (
                      <Button size="sm" asChild className="bg-brand text-brand-foreground hover:bg-brand-hover">
                        <Link href={`/career/jobs/${latestDraft.id}`}>继续精修（第 {latestDraft.version} 版）</Link>
                      </Button>
                    ) : (
                      <Button size="sm" asChild className="bg-brand text-brand-foreground hover:bg-brand-hover">
                        <Link href={`/career/new?jobId=${job.id}`}>去生成第一版简历</Link>
                      </Button>
                    )}
                    <Button variant="outline" size="sm" asChild>
                      <Link href={`/career/new?jobId=${job.id}`}>编辑岗位 JD</Link>
                    </Button>
                  </div>
                </div>

                {/* Draft Versions inside this Job */}
                {jobDrafts.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/30 p-3">
                    <div className="text-xs font-medium text-muted-foreground">草稿版本</div>
                    <div className="space-y-1.5">
                      {jobDrafts.map((draft) => {
                        const ownFinals = finalsByDraft.get(draft.id) ?? [];
                        return (
                          <div
                            key={draft.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-3 py-2 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-foreground">第 {draft.version} 版</span>
                              {draft.provisional && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                  含待核准表述
                                </span>
                              )}
                              <span className="text-muted-foreground">
                                {draft.mode === 'model' ? '模型建议' : '本地选材'} · {draft.pageCount || '?'} 页 ·{' '}
                                {formatTime(draft.updatedAt)}
                              </span>
                              {ownFinals.map((f) => (
                                <span
                                  key={f.id}
                                  className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                >
                                  已定稿 v{f.version}
                                </span>
                              ))}
                            </div>
                            <Button variant="outline" size="xs" asChild>
                              <Link href={`/career/jobs/${draft.id}`}>打开工作台</Link>
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Finalized Exports inside this Job */}
                {jobFinals.length > 0 && (
                  <div className="space-y-2 rounded-lg border border-emerald-200/70 bg-emerald-50/30 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/20">
                    <div className="text-xs font-medium text-emerald-900 dark:text-emerald-200">已定稿导出与面试</div>
                    {jobFinals.map((item) => (
                      <div key={item.id} className="space-y-2 rounded-md border border-border bg-background p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                              定稿 v{item.version}
                            </span>
                            <span className="text-muted-foreground">
                              {formatTime(item.createdAt)} · {item.pageCount} 页
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => void downloadFinal(item.id, 'pdf').catch((err) => setError(err.message))}
                            >
                              下载 PDF
                            </Button>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => void downloadFinal(item.id, 'docx').catch((err) => setError(err.message))}
                            >
                              下载 Word
                            </Button>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => void downloadFinal(item.id, 'png').catch((err) => setError(err.message))}
                            >
                              图片简历
                            </Button>
                            {typeof window !== 'undefined' && window.jade?.revealExport && (
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() => void window.jade?.revealExport?.(item.pdfFileName)}
                              >
                                定位文件
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="xs"
                              className="border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200"
                              onClick={() =>
                                setApplyTarget({
                                  jobId: job.id,
                                  company: job.company,
                                  title: job.title,
                                  finals: jobFinals.map((f) => ({ id: f.id, version: f.version })),
                                  defaultFinalId: item.id,
                                })
                              }
                            >
                              记入投递台账
                            </Button>
                            <InterviewStarter finalId={item.id} stretchCount={item.stretchCount ?? 0} />
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setOpenedFinalId(openedFinalId === item.id ? null : item.id)}
                            >
                              {openedFinalId === item.id ? '收起来源' : '查看每句来源'}
                            </Button>
                          </div>
                        </div>
                        {openedFinalId === item.id && (
                          <div className="max-h-72 space-y-1 overflow-y-auto rounded-md bg-muted/40 p-2">
                            {item.sources.map((source) => (
                              <div key={source.factId} className="px-2 py-1 text-xs">
                                <span className="text-foreground">{source.text}</span>
                                <span className="ml-2 text-muted-foreground">
                                  {source.sources.map((entry) => `${entry.file} ${entry.location}`).join('；')}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {applyTarget && (
        <QuickApplyModal
          open={Boolean(applyTarget)}
          onClose={() => setApplyTarget(null)}
          jobId={applyTarget.jobId}
          company={applyTarget.company}
          title={applyTarget.title}
          finals={applyTarget.finals}
          defaultFinalId={applyTarget.defaultFinalId}
        />
      )}
    </div>
  );
}
