'use client';

import { useEffect, useMemo, useState } from 'react';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Notice } from './notice';
import { InterviewStarter } from './draft-editor';
import { downloadFinal, formatTime, request } from '@/lib/career/client';
import type { Draft, FinalRecord, Job } from '@/lib/career/types';

/** 岗位版本: saved jobs awaiting drafts, every version made for every job, and finalized exports. */
export function JobsPage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [finals, setFinals] = useState<FinalRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState<string | null>(null);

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

  const draftJobIds = useMemo(() => new Set(drafts.map((d) => d.jobId)), [drafts]);

  const unDraftedJobs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return jobs.filter(
      (job) =>
        !draftJobIds.has(job.id) &&
        (!needle || `${job.company} ${job.title}`.toLowerCase().includes(needle)),
    );
  }, [jobs, draftJobIds, query]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return drafts.filter((draft) => !needle || `${draft.company} ${draft.jobTitle}`.toLowerCase().includes(needle));
  }, [drafts, query]);
  const shownFinals = finals.filter(
    (item) => !query.trim() || `${item.company} ${item.title}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-foreground">岗位版本</h1>
          <p className="mt-1 text-sm text-zinc-500">每次生成或改稿都是一版；定稿后内容和导出文件固定，之后的修改生成新的一版。</p>
        </div>
        <Input className="w-64" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="按公司或岗位查找" />
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      {loaded && drafts.length === 0 && jobs.length === 0 && (
        <div className="rounded-xl border-2 border-dashed border-zinc-200 px-6 py-10 text-center text-zinc-500 dark:border-zinc-700">
          还没有保存过目标岗位或岗位稿。
          <Link href="/career/new" className="ml-1 text-sky-700 underline-offset-2 hover:underline dark:text-sky-300">
            去新建岗位
          </Link>
        </div>
      )}

      {unDraftedJobs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">已保存岗位（待生成简历）</h2>
          {unDraftedJobs.map((job) => (
            <div key={job.id} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">{job.company}</span>
                <span className="text-zinc-500">·</span>
                <span className="text-zinc-800 dark:text-zinc-200">{job.title}</span>
                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  尚未生成草稿
                </span>
                {(job.jdRevisions?.length ?? 1) > 1 && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    JD v{job.jdRevisions?.length}
                  </span>
                )}
                <span className="text-xs text-zinc-500">
                  {job.requirements?.length ?? 0} 条要求 · {formatTime(job.updatedAt)}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild>
                  <Link href={`/career/new?jobId=${job.id}`}>继续编辑 / 生成简历</Link>
                </Button>
              </div>
            </div>
          ))}
        </section>
      )}

      {shown.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">岗位草稿</h2>
          {shown.map((draft) => {
            const own = finals.filter((item) => item.draftId === draft.id);
            return (
              <div key={draft.id} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{draft.company}</span>
                  <span className="text-zinc-500">·</span>
                  <span className="text-zinc-800 dark:text-zinc-200">{draft.jobTitle}</span>
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    第 {draft.version} 版
                  </span>
                  {draft.provisional && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                      含待核准表述
                    </span>
                  )}
                  <span className="text-xs text-zinc-500">
                    {draft.mode === 'model' ? '模型建议' : '本地选材'} · {draft.pageCount || '?'} 页 · {formatTime(draft.updatedAt)}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" asChild>
                    <Link href={`/career/jobs/${draft.id}`}>继续修改</Link>
                  </Button>
                  <Button variant="ghost" size="sm" asChild>
                    <Link href={`/career/new?jobId=${draft.jobId}`}>编辑岗位 JD</Link>
                  </Button>
                  {own.length === 0 ? (
                    <span className="self-center text-xs text-zinc-400">未定稿</span>
                  ) : (
                    own.map((item) => (
                      <span
                        key={item.id}
                        className="self-center rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                      >
                        已定稿 v{item.version}
                      </span>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {shownFinals.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">已定稿</h2>
          {shownFinals.map((item) => (
            <div key={item.id} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">{item.company}</span>
                <span className="text-zinc-500">·</span>
                <span className="text-zinc-800 dark:text-zinc-200">{item.title}</span>
                <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">v{item.version}</span>
                <span className="text-xs text-zinc-500">{formatTime(item.createdAt)} · {item.pageCount} 页</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void downloadFinal(item.id, 'docx').catch((err) => setError(err.message))}>
                  下载 Word
                </Button>
                <Button variant="outline" size="sm" onClick={() => void downloadFinal(item.id, 'pdf').catch((err) => setError(err.message))}>
                  下载 PDF
                </Button>
                <Button variant="outline" size="sm" onClick={() => void downloadFinal(item.id, 'png').catch((err) => setError(err.message))}>
                  下载图片简历
                </Button>
                <InterviewStarter finalId={item.id} />
                <Button variant="ghost" size="sm" onClick={() => setOpened(opened === item.id ? null : item.id)}>
                  {opened === item.id ? '收起来源' : '查看每句的来源'}
                </Button>
              </div>
              {opened === item.id && (
                <div className="mt-3 max-h-80 space-y-1 overflow-y-auto rounded-md bg-zinc-50 p-2 dark:bg-zinc-900">
                  {item.sources.map((source) => (
                    <div key={source.factId} className="px-2 py-1 text-xs">
                      <span className="text-zinc-800 dark:text-zinc-200">{source.text}</span>
                      <span className="ml-2 text-zinc-500">{source.sources.map((entry) => `${entry.file} ${entry.location}`).join('；')}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
