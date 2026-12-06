'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { useRouter } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmActionDialog } from './confirm-action-dialog';
import { Notice } from './notice';
import { emitSummaryRefresh, useDirtyForm } from './use-dirty-guard';
import { hasModel, modelHeaders, patch, post, request } from '@/lib/career/client';
import type { CompanyResearch, CompanySource, Job, Requirement } from '@/lib/career/types';

/**
 * 新建 / 编辑岗位: paste what the recruiter wrote, update in place (never duplicating),
 * refine requirement classification manually, and jump straight to the draft workbench.
 */

interface GenerateResult {
  draft: { id: string };
  note: string;
  pageCount: number;
}

const RESEARCH_STATUS: Record<CompanyResearch['status'], { label: string; tone: 'ok' | 'info' | 'error' }> = {
  official: { label: '已读到公司官网资料', tone: 'ok' },
  candidates: { label: '搜到了几个域名，还没确认哪个是官网', tone: 'info' },
  unverified: { label: '没有找到可核实的公司资料，按通用情况处理', tone: 'info' },
  failed: { label: '联网查询失败，按通用情况处理', tone: 'error' },
  skipped: { label: '没有提供链接，未查询公司背景', tone: 'info' },
};

const REQ_KINDS: Requirement['kind'][] = ['硬性要求', '职责', '加分项'];

export function NewJobPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialJobId = searchParams.get('jobId');

  const [company, setCompany] = useState('');
  const [title, setTitle] = useState('');
  const [city, setCity] = useState('');
  const [salary, setSalary] = useState('');
  const [link, setLink] = useState('');
  const [jd, setJd] = useState('');
  const [syncToDiscovery, setSyncToDiscovery] = useState(true);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  // Content first: the default keeps every relevant paragraph and lets the layout flow.
  const [pages, setPages] = useState<0 | 1 | 2>(0);
  const [useModel, setUseModel] = useState(false);
  const [allowProvisional, setAllowProvisional] = useState(false);
  const [provisionalCount, setProvisionalCount] = useState(0);
  const [modelReady, setModelReady] = useState(false);
  const [modelConfirmOpen, setModelConfirmOpen] = useState(false);
  const [skipModelPromptSession, setSkipModelPromptSession] = useState(false);

  const isDirty = job
    ? company !== job.company ||
      title !== job.title ||
      link !== (job.link ?? '') ||
      jd !== job.jd
    : Boolean(company.trim() || title.trim() || jd.trim());
  useDirtyForm('new-job-form', isDirty);

  useEffect(() => {
    setModelReady(hasModel());
    request<{ facts: { provisional?: boolean }[] } | null>('/api/career/master')
      .then((master) => setProvisionalCount(master?.facts.filter((fact) => fact.provisional).length ?? 0))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!initialJobId) return;
    request<Job>(`/api/career/jobs/${initialJobId}`)
      .then((loaded) => {
        if (!loaded) return;
        setJob(loaded);
        setCompany(loaded.company);
        setTitle(loaded.title);
        setLink(loaded.link ?? '');
        setJd(loaded.jd);
        setError('');
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '读取岗位失败');
      });
  }, [initialJobId]);

  const research = async (target: Job, officialLink?: string) => {
    setBusy('research');
    setError('');
    try {
      const researchResult = await post<CompanyResearch>(
        `/api/career/jobs/${target.id}/research`,
        officialLink ? { officialLink } : {},
      );
      setJob({ ...target, research: researchResult });
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询公司背景失败');
    } finally {
      setBusy('');
    }
  };

  const resetForNew = () => {
    setJob(null);
    setCompany('');
    setTitle('');
    setCity('');
    setSalary('');
    setLink('');
    setJd('');
    setNotice('');
    setError('');
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', window.location.pathname);
    }
  };

  const save = async () => {
    setBusy('save');
    setError('');
    setNotice('');
    try {
      if (job) {
        const companyOrLinkChanged = company.trim() !== job.company || link.trim() !== (job.link ?? '');
        const updated = await patch<Job>(`/api/career/jobs/${job.id}`, { company, title, jd, link });
        setJob(updated);
        const revCount = updated.jdRevisions?.length ?? 1;
        const msg =
          `已更新岗位「${updated.company} · ${updated.title}」（未新建重复岗位，当前 JD 修订第 ${revCount} 版；已投定稿仍对应原 JD）。`;
        setNotice(msg);
        toast.success('岗位已原地更新并同步关联数据');
        emitSummaryRefresh();
        if (companyOrLinkChanged) {
          await research(updated);
        }
      } else {
        const created = await post<Job & { syncedDiscoveredId?: string | null }>('/api/career/jobs', {
          company,
          title,
          jd,
          link,
          city,
          salary,
          syncToDiscovery,
        });
        setJob(created);
        if (typeof window !== 'undefined') {
          window.history.replaceState(null, '', `${window.location.pathname}?jobId=${created.id}`);
        }
        const okMsg = created.syncedDiscoveredId
          ? '已保存岗位并同步加入「岗位发现」对比排序，可在下方继续生成首版简历草稿。'
          : '已保存岗位，可在上方继续修改 JD 或在下方生成简历草稿。';
        setNotice(okMsg);
        toast.success('目标岗位已创建');
        emitSummaryRefresh();
        await research(created);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存岗位失败');
    } finally {
      setBusy('');
    }
  };

  const updateRequirementKind = async (reqId: string, nextKind: Requirement['kind']) => {
    if (!job) return;
    const nextReqs = job.requirements.map((req) =>
      req.id === reqId ? { ...req, kind: nextKind, manualKind: true } : req,
    );
    setJob({ ...job, requirements: nextReqs });
    try {
      const updated = await patch<Job>(`/api/career/jobs/${job.id}`, { requirements: nextReqs });
      setJob(updated);
      setNotice(`已更新该条要求分类为「${nextKind}」，后续匹配与选段将按修正结果执行。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新要求分类失败');
    }
  };

  const runGenerate = async () => {
    if (!job) return;
    if (busy === 'generate') return;
    setBusy('generate');
    setError('');
    setNotice('');
    try {
      const made = await post<GenerateResult>(
        `/api/career/jobs/${job.id}/drafts`,
        { pages, allowModel: useModel, allowProvisional },
        useModel ? modelHeaders() : undefined,
      );
      emitSummaryRefresh();
      toast.success('已生成简历草稿，正在进入岗位精修工作台');
      router.push(`/career/jobs/${made.draft.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成失败');
    } finally {
      setBusy('');
    }
  };

  const generate = () => {
    if (!job || busy === 'generate') return;
    if (useModel) {
      const skipSession =
        typeof window !== 'undefined' && sessionStorage.getItem('cw_skip_nomodel_confirm') === '1';
      if (!skipSession) {
        setSkipModelPromptSession(false);
        setModelConfirmOpen(true);
        return;
      }
    }
    void runGenerate();
  };

  const status = job ? RESEARCH_STATUS[job.research.status] : null;
  const revisions = job?.jdRevisions ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {job ? `编辑岗位 · ${job.company}` : '新建岗位'}
        </h1>
        {job && (
          <Button variant="outline" size="sm" onClick={resetForNew} disabled={busy !== ''}>
            新建另一个岗位
          </Button>
        )}
      </div>

      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label>公司</Label>
            <Input value={company} onChange={(event) => setCompany(event.target.value)} placeholder="招聘页上写的公司名" />
          </div>
          <div>
            <Label>岗位</Label>
            <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="如：产品经理" />
          </div>
          {!job && (
            <>
              <div>
                <Label>城市（可选）</Label>
                <Input value={city} onChange={(event) => setCity(event.target.value)} placeholder="如：深圳 / 上海" />
              </div>
              <div>
                <Label>薪资范围（可选）</Label>
                <Input value={salary} onChange={(event) => setSalary(event.target.value)} placeholder="如：25-35K" />
              </div>
            </>
          )}
        </div>
        {!job && (
          <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={syncToDiscovery}
              onChange={(event) => setSyncToDiscovery(event.target.checked)}
            />
            <span>同步加入「岗位发现」池按 4 维模型统一评分对比（推荐）</span>
          </label>
        )}
        <div>
          <Label>招聘页链接（可选，用来查公司背景）</Label>
          <Input value={link} onChange={(event) => setLink(event.target.value)} placeholder="https://" />
        </div>
        <div>
          <Label>招聘原文</Label>
          <Textarea
            rows={10}
            value={jd}
            onChange={(event) => setJd(event.target.value)}
            placeholder={'把职责和要求原样粘贴进来，不要改写。\n\n岗位职责\n1. …\n任职要求\n1. …'}
          />
        </div>
        {job && (
          <p className="text-xs text-zinc-500">
            已拆成 {job.requirements.length} 句：硬性要求{' '}
            {job.requirements.filter((item) => item.kind === '硬性要求').length}，职责{' '}
            {job.requirements.filter((item) => item.kind === '职责').length}，加分项{' '}
            {job.requirements.filter((item) => item.kind === '加分项').length}。修改后点击「保存更新」将原地更新并保留 JD 修订。
          </p>
        )}
        <div className="flex gap-2">
          <Button
            disabled={!company.trim() || !title.trim() || jd.trim().length < 10 || busy !== ''}
            onClick={() => void save()}
          >
            {job ? '保存更新' : '保存岗位'}
          </Button>
          {job && (
            <Button variant="outline" disabled={busy !== ''} onClick={() => void research(job)}>
              重新查公司背景
            </Button>
          )}
        </div>

        {job && job.requirements.length > 0 && (
          <details className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <summary className="cursor-pointer text-xs font-medium text-zinc-700 dark:text-zinc-300">
              JD 要求拆分与分类（点击可手动调整「硬性要求 / 职责 / 加分项」）
            </summary>
            <div className="mt-2.5 space-y-1.5">
              {job.requirements.map((req) => (
                <div
                  key={req.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <span className="flex-1 text-zinc-800 dark:text-zinc-200">
                    {req.text}
                    {req.manualKind && <span className="ml-1.5 text-[10px] text-sky-600">（已人工修正）</span>}
                  </span>
                  <div className="flex items-center gap-1">
                    {REQ_KINDS.map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => void updateRequirementKind(req.id, kind)}
                        className={`rounded px-2 py-0.5 text-[11px] transition ${
                          req.kind === kind
                            ? kind === '硬性要求'
                              ? 'bg-rose-600 text-white'
                              : kind === '职责'
                                ? 'bg-zinc-900 text-white'
                                : 'bg-sky-600 text-white'
                            : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100'
                        }`}
                      >
                        {kind}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}

        {revisions.length > 1 && (
          <details className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <summary className="cursor-pointer text-xs font-medium text-zinc-700 dark:text-zinc-300">
              JD 修订历史（共 {revisions.length} 版 · 已投定稿仍对应当时的 JD）
            </summary>
            <div className="mt-2 space-y-2">
              {revisions.map((rev) => (
                <div key={rev.version} className="rounded border border-zinc-200 bg-white p-2 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="font-medium text-zinc-700 dark:text-zinc-300">
                    v{rev.version} · {new Date(rev.savedAt).toLocaleString('zh-CN')}
                  </div>
                  <pre className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap text-[11px] text-zinc-500">
                    {rev.jd}
                  </pre>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {error && <Notice tone="error">{error}</Notice>}

      {job && status && (
        <section className="space-y-2 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
            公司背景{' '}
            <span
              className={`ml-1 text-xs font-normal ${
                status.tone === 'error' ? 'text-red-600' : status.tone === 'ok' ? 'text-emerald-700' : 'text-zinc-500'
              }`}
            >
              {status.label}
            </span>
          </h2>
          {job.research.background && <p className="text-sm leading-6 text-zinc-800 dark:text-zinc-200">{job.research.background}</p>}
          <p className="text-xs text-zinc-500">公司背景只用来调整经历的相关度。每个岗位固定用生成那一刻的招聘原文和公司资料。</p>
          {job.research.sources.length > 0 && (
            <ul className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              {job.research.sources.map((source) => (
                <SourceLine key={source.url} source={source} />
              ))}
            </ul>
          )}
          {job.research.candidates.length > 0 && (
            <div className="rounded-md bg-zinc-50 p-2 text-xs dark:bg-zinc-900">
              <p className="mb-1 text-zinc-500">搜到的域名里没能确认哪个是官网。你可以指定，或贴一个官网链接：</p>
              {job.research.candidates.map((candidate) => (
                <button
                  key={candidate.url}
                  type="button"
                  className="mr-2 rounded bg-white px-2 py-1 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  onClick={() => void research(job, candidate.url)}
                >
                  {candidate.title || candidate.url} · 这是官网
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {job && (
        <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">怎么生成</h2>
          <div className="flex items-center gap-4 text-sm">
            <Label>篇幅</Label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={pages === 0} onChange={() => setPages(0)} /> 不限（内容优先）
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={pages === 1} onChange={() => setPages(1)} /> 一页
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={pages === 2} onChange={() => setPages(2)} /> 两页
            </label>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" disabled={!modelReady} checked={useModel} onChange={(event) => setUseModel(event.target.checked)} />
            <span className={modelReady ? '' : 'text-zinc-400'}>
              让模型提出改写建议（逐句核对后才采用，发送前会再问你一次）
              {!modelReady && ' — 还没有配置模型，可在「设置」里配置'}
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={allowProvisional} onChange={(event) => setAllowProvisional(event.target.checked)} />
            <span>
              允许用暂用、尚未核准的职称／时间／联系方式
              {provisionalCount > 0 ? `（母稿里有 ${provisionalCount} 处待你核准）` : '（母稿里没有待核准的表述）'}
            </span>
          </label>
          <Button disabled={busy !== ''} onClick={() => generate()}>
            {busy === 'generate' ? '正在生成…' : '生成简历'}
          </Button>
        </section>
      )}

      {notice && <Notice tone="info">{notice}</Notice>}

      <ConfirmActionDialog
        open={modelConfirmOpen}
        onOpenChange={setModelConfirmOpen}
        title="使用外部 AI 模型提出改写建议"
        description={'将把已确认的母简历段落和招聘要求（含公司名与岗位名）发送给你配置的模型，每条建议均会做数字、时间、否定词与交付状态核对。继续吗？'}
        confirmText="确认发送并生成"
        onConfirm={() => {
          if (skipModelPromptSession && typeof window !== 'undefined') {
            sessionStorage.setItem('cw_skip_nomodel_confirm', '1');
          }
          setModelConfirmOpen(false);
          void runGenerate();
        }}
      >
        <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={skipModelPromptSession}
            onChange={(e) => setSkipModelPromptSession(e.target.checked)}
          />
          <span>本次会话不再提醒（直到关闭应用）</span>
        </label>
      </ConfirmActionDialog>
    </div>
  );
}

function SourceLine({ source }: { source: CompanySource }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2">
      <a href={source.url} target="_blank" rel="noreferrer" className="text-sky-700 underline-offset-2 hover:underline dark:text-sky-300">
        {source.title || source.url}
      </a>
      <span className="text-zinc-400">{source.official ? '官网' : '非官网，仅供参考'}</span>
      <span className="text-zinc-400">{source.readAt.slice(0, 10)} 读取</span>
    </li>
  );
}
