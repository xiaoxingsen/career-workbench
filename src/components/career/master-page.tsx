'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Layers, Merge, Plus } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Notice } from './notice';
import { CONFLICT_TYPE, Sources, StatusBadge } from './sources';
import { ExperienceGroupOptimizer, ExperienceOptimizer } from './experience-optimizer';
import { MasterExportModal } from './master-export-modal';
import { SectionAdder } from './section-adder';
import { EDITED_NOTE } from '@/lib/career/types';
import { downloadMasterBackup, post, put, request } from '@/lib/career/client';
import type { BundleCounts } from '@/lib/career/transfer';
import type { Conflict, Fact } from '@/lib/career/types';

/**
 * 母简历: one readable master résumé. Import old material, review structured
 * cards, optimize single points or entire experiences with context, and settle
 * conflicts in one place.
 */

interface MasterRow {
  revision: number;
  facts: Fact[];
  conflicts: Conflict[];
  note: string;
  createdAt: string;
}

interface PreviewFact extends Fact {
  _excluded?: boolean;
}

interface ImportItem {
  name: string;
  file?: File;
  text?: string;
  modifiedAt?: string;
  facts: PreviewFact[];
  warnings: string[];
  edited?: boolean;
}

interface ImportResult {
  added: number;
  mergedIntoExisting: number;
  newConflicts: Conflict[];
  confirmed: number;
  provisional: number;
  waiting: number;
  warnings: string[];
}

const SECTIONS = ['工作经历', '实习经历', '项目经历', '科研经历', '教育背景', '专业技能', '个人简介', '荣誉奖项', '证书', '基本信息'];
/** Sections printed as a plain list: every paragraph stands on its own. */
const FLAT = new Set(['个人简介', '专业技能', '证书', '补充说明']);
const LEAD_TITLE_RE = /^([^\s：:|｜]{2,16})([：:])\s*([\s\S]+)$/;

function renderLeadText(text: string) {
  const match = LEAD_TITLE_RE.exec(text);
  if (!match) return <span>{text}</span>;
  return (
    <>
      <span className="font-semibold text-zinc-950 dark:text-zinc-50">
        {match[1]}
        {match[2]}
      </span>{' '}
      <span>{match[3]}</span>
    </>
  );
}

function joinSegments(previous: string, next: string): string {
  const a = previous.trim();
  const b = next.trim();
  if (!a) return b;
  if (!b) return a;
  const space = /[A-Za-z0-9)]$/.test(a) && /^[A-Za-z0-9(]/.test(b) ? ' ' : '';
  return `${a}${space}${b}`;
}

function recomputePreviewGroups(facts: PreviewFact[]): PreviewFact[] {
  const activeGroupBySection = new Map<string, string>();
  return facts.map((fact) => {
    if (fact.section === '基本信息' || FLAT.has(fact.section)) return fact;
    if (fact.kind === 'header') {
      const nextGroup = fact.text.trim() || fact.group;
      activeGroupBySection.set(fact.section, nextGroup);
      return { ...fact, group: nextGroup, block: nextGroup };
    }
    const group = activeGroupBySection.get(fact.section) ?? fact.group;
    return { ...fact, group, block: group };
  });
}

function summarizePreview(facts: PreviewFact[]) {
  const active = facts.filter((f) => !f._excluded);
  const sections = new Set(active.map((f) => f.section));
  const groups = new Set(active.filter((f) => f.section !== '基本信息' && !FLAT.has(f.section)).map((f) => `${f.section}::${f.group}`));
  const bullets = active.filter((f) => f.kind === 'bullet').length;
  return { total: active.length, sections: sections.size, groups: groups.size, bullets };
}

export function MasterPage() {
  const [master, setMaster] = useState<MasterRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupCounts, setBackupCounts] = useState<BundleCounts | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    fileName: string;
    payload: Record<string, unknown>;
    isBundle: boolean;
    counts: Partial<BundleCounts>;
  } | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [addingSection, setAddingSection] = useState<string | null>(null);
  const [profileConfigured, setProfileConfigured] = useState(false);
  const [hasCareerJobs, setHasCareerJobs] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [highlightedFactId, setHighlightedFactId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const restoreInput = useRef<HTMLInputElement>(null);
  const [pasted, setPasted] = useState('');
  const [queue, setQueue] = useState<ImportItem[]>([]);
  const [previewExpanded, setPreviewExpanded] = useState<Record<string, boolean>>({});
  const [adopt, setAdopt] = useState(true);
  const [context, setContext] = useState<'resume' | 'project'>('resume');
  const [provisionalLatest, setProvisionalLatest] = useState(true);

  const load = useCallback(async () => {
    try {
      const [masterData, summaryData, profileData] = await Promise.all([
        request<MasterRow | null>('/api/career/master'),
        request<BundleCounts>('/api/career/master/export?summary=1').catch(() => null),
        request<{ stored: { headline?: string; primaryDirectionKey?: string; preferredCities?: string[] } }>('/api/career/profile').catch(() => null),
      ]);
      setMaster(masterData ?? null);
      if (summaryData) {
        setBackupCounts(summaryData);
        setHasCareerJobs((summaryData.jobs ?? 0) > 0 || (summaryData.discoveredJobs ?? 0) > 0);
      }
      if (profileData?.stored) {
        const s = profileData.stored;
        setProfileConfigured(
          Boolean(s.headline?.trim() || s.primaryDirectionKey?.trim() || (s.preferredCities?.length ?? 0) > 0),
        );
      }
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取母简历失败');
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    try {
      if (localStorage.getItem('cw_onboarding_dismissed') === '1') {
        setOnboardingDismissed(true);
      }
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      const factParam = new URLSearchParams(window.location.search).get('fact');
      if (factParam) {
        setHighlightedFactId(factParam);
        setExpanded(factParam);
      }
    }
    void load();
  }, [load]);

  useEffect(() => {
    if (!highlightedFactId || !master?.facts?.length) return;
    const target = master.facts.find((f) => f.id === highlightedFactId);
    if (!target) return;
    const groupKey = `${target.section}::${target.group}`;
    setCollapsedGroups((prev) => (prev[groupKey] ? { ...prev, [groupKey]: false } : prev));
    const timer = setTimeout(() => {
      const el = document.querySelector(`[data-fact-id="${highlightedFactId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => clearTimeout(timer);
  }, [highlightedFactId, master?.facts]);

  const save = async (facts: Fact[], note: string) => {
    if (!master) return;
    setBusy(true);
    setMessage('');
    try {
      await put('/api/career/master', { baseRevision: master.revision, facts, note });
      await load();
    } catch (err) {
      const e = err as Error & { status?: number };
      setError(e.status === 409 ? `${e.message}` : e.message);
    } finally {
      setBusy(false);
    }
  };

  const change = (id: string, patch: Partial<Fact>, note: string) =>
    save(master!.facts.map((fact) => (fact.id === id ? { ...fact, ...patch } : fact)), note);

  const previewFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setBusy(true);
    setError('');
    const items: ImportItem[] = [];
    for (const file of Array.from(list)) {
      try {
        const form = new FormData();
        form.append('file', file);
        form.append('modifiedAt', new Date(file.lastModified).toISOString());
        form.append('context', context);
        const preview = await request<{ facts: Fact[]; warnings: string[] }>('/api/career/master/preview', { method: 'POST', body: form });
        items.push({
          name: file.name,
          file,
          modifiedAt: new Date(file.lastModified).toISOString(),
          facts: preview.facts,
          warnings: preview.warnings,
        });
      } catch (err) {
        items.push({
          name: file.name,
          file,
          facts: [],
          warnings: [err instanceof Error ? err.message : '无法读取'],
        });
      }
    }
    setQueue(items);
    if (items.length === 1) setPreviewExpanded({ [items[0].name]: true });
    else setPreviewExpanded({});
    setBusy(false);
  };

  const previewPasted = async () => {
    if (!pasted.trim()) return;
    setBusy(true);
    setError('');
    try {
      const preview = await post<{ facts: Fact[]; warnings: string[] }>('/api/career/master/preview', { name: '手工粘贴', text: pasted, context });
      setQueue([{ name: '手工粘贴', text: pasted, facts: preview.facts, warnings: preview.warnings }]);
      setPreviewExpanded({ 手工粘贴: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法读取');
    } finally {
      setBusy(false);
    }
  };

  const updateQueueFacts = (itemIndex: number, updater: (facts: PreviewFact[]) => PreviewFact[]) => {
    setQueue((prev) =>
      prev.map((item, idx) =>
        idx === itemIndex ? { ...item, facts: recomputePreviewGroups(updater(item.facts)), edited: true } : item,
      ),
    );
  };

  const confirmImport = async () => {
    setBusy(true);
    setError('');
    const lines: string[] = [];
    let conflicts = 0;
    let waiting = 0;
    let provisional = 0;
    try {
      for (const item of queue) {
        const activeFacts = item.facts.filter((f) => !f._excluded).map(({ _excluded: _ignored, ...rest }) => rest);
        const result = item.edited
          ? await post<ImportResult>('/api/career/master/import', {
              name: item.name,
              ...(item.modifiedAt ? { modifiedAt: item.modifiedAt } : {}),
              facts: activeFacts,
              adopt,
              provisionalLatest,
              context,
            })
          : item.file
            ? await request<ImportResult>('/api/career/master/import', {
                method: 'POST',
                body: (() => {
                  const form = new FormData();
                  form.append('file', item.file!);
                  if (item.modifiedAt) form.append('modifiedAt', item.modifiedAt);
                  form.append('context', context);
                  form.append('adopt', String(adopt));
                  form.append('provisionalLatest', String(provisionalLatest));
                  return form;
                })(),
              })
            : await post<ImportResult>('/api/career/master/import', { name: item.name, text: item.text, adopt, provisionalLatest, context });
        conflicts += result.newConflicts.length;
        waiting += result.waiting;
        provisional += result.provisional;
        lines.push(`${item.name}：新增 ${result.added} 段，并入已有段落 ${result.mergedIntoExisting} 处${result.warnings.length ? `（${result.warnings.join('；')}）` : ''}`);
      }
      setMessage(
        `已导入 ${queue.length} 份材料。${lines.join(' | ')}` +
          (conflicts > 0 ? ` 新发现 ${conflicts} 处需要你核准。` : '') +
          (provisional > 0 ? ` 其中 ${provisional} 段暂按最近修改文件的写法采用，待你核准。` : '') +
          (!adopt && waiting > 0 ? ` 这 ${waiting} 段还没有确认，确认后才会用于岗位稿。` : ''),
      );
      setQueue([]);
      setPasted('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setBusy(false);
    }
  };

  const exportBackup = async (scope: 'bundle' | 'master' = 'bundle') => {
    setBusy(true);
    setError('');
    try {
      const { fileName, summary } = await downloadMasterBackup(scope);
      const countNote =
        scope === 'bundle' && summary
          ? `（母简历 ${Number(summary.revisions ?? 0)} 次修订 / ${Number(summary.facts ?? 0)} 段、目标岗位 ${Number(summary.jobs ?? 0)}、草稿 ${Number(summary.drafts ?? 0)}、定稿 ${Number(summary.finals ?? 0)}、投递台账 ${Number(summary.applications ?? 0)}、发现岗位 ${Number(summary.discoveredJobs ?? 0)}[含收藏 ${Number(summary.shortlistedJobs ?? 0)}]、投递队列 ${Number(summary.deliveryQueue ?? 0)}、参考素材 ${Number(summary.referenceMaterials ?? 0)}、求职方向 ${Number(summary.targetDirections ?? 0)}[自定义 ${Number(summary.customDirections ?? 0)}]、技能成长 ${Number(summary.skillsGrowth ?? 0)}）`
          : '';
      setMessage(`已导出 ${fileName}${countNote}。请存到本机之外（网盘、U 盘或另一台机器），重装后再导入（不含模型密钥与本机绝对路径）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      setBusy(false);
    }
  };

  const inspectBackupFile = async (file: File) => {
    setError('');
    try {
      const payload = JSON.parse(await file.text()) as Record<string, unknown>;
      const isBundle = payload?.format === 'career-workbench/bundle';
      const rawRevisions = Array.isArray(payload.revisions) ? payload.revisions : [];
      const latestRev = rawRevisions[rawRevisions.length - 1] as { facts?: unknown[] } | undefined;
      const rawJobs = Array.isArray(payload.jobs) ? payload.jobs : [];
      const rawDrafts = Array.isArray(payload.drafts) ? payload.drafts : [];
      const rawFinals = Array.isArray(payload.finals) ? payload.finals : [];
      const rawApps = Array.isArray(payload.applications) ? payload.applications : [];
      const rawGrowth = Array.isArray(payload.skillsGrowth) ? payload.skillsGrowth : [];
      const rawDiscovered = Array.isArray(payload.discoveredJobs) ? (payload.discoveredJobs as Array<Record<string, unknown>>) : [];
      const rawQueue = Array.isArray(payload.deliveryQueue) ? payload.deliveryQueue : [];
      const rawDirs = Array.isArray(payload.targetDirections) ? (payload.targetDirections as Array<Record<string, unknown>>) : [];
      const rawMaterials = Array.isArray(payload.referenceMaterials) ? payload.referenceMaterials : [];
      setPendingRestore({
        fileName: file.name,
        payload,
        isBundle,
        counts: {
          revisions: rawRevisions.length,
          facts: Array.isArray(latestRev?.facts) ? latestRev.facts.length : 0,
          jobs: rawJobs.length,
          drafts: rawDrafts.length,
          finals: rawFinals.length,
          applications: rawApps.length,
          skillsGrowth: rawGrowth.length,
          discoveredJobs: rawDiscovered.length,
          shortlistedJobs: rawDiscovered.filter((d) => d.status === 'shortlisted').length,
          deliveryQueue: rawQueue.length,
          targetDirections: rawDirs.length,
          customDirections: rawDirs.filter((d) => !d.builtin).length,
          referenceMaterials: rawMaterials.length,
          hasDiscoverySettings: Boolean(payload.discoverySettings),
        },
      });
      setBackupOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取备份文件失败，请确认是有效的 JSON 备份');
    } finally {
      if (restoreInput.current) restoreInput.current.value = '';
    }
  };

  const executeRestore = async (scope: 'master' | 'all') => {
    if (!pendingRestore) return;
    setBusy(true);
    setError('');
    try {
      const send = (replace: boolean) =>
        post<{ message: string }>('/api/career/master/restore', {
          exchange: pendingRestore.payload,
          replace,
          scope,
        });
      let result: { message: string };
      try {
        result = await send(false);
      } catch (err) {
        const typed = err as Error & { status?: number };
        if (typed.status !== 409) throw err;
        const label = scope === 'all' ? '全部工作台数据' : '现有母简历';
        const confirmed = window.confirm(`${typed.message}\n\n恢复会用备份替换${label}，且无法撤销。确定继续吗？`);
        if (!confirmed) {
          setMessage('已取消恢复，原有数据没有改动。');
          return;
        }
        result = await send(true);
      }
      setMessage(result.message);
      setPendingRestore(null);
      setBackupOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败，现有数据没有改动');
    } finally {
      setBusy(false);
    }
  };

  const visible = useMemo(() => (master?.facts ?? []).filter((fact) => !fact.archived), [master]);
  const hidden = useMemo(() => (master?.facts ?? []).filter((fact) => fact.archived), [master]);
  const openConflicts = master?.conflicts.filter((conflict) => !conflict.chosenFactId) ?? [];
  const settled = master?.conflicts.filter((conflict) => conflict.chosenFactId) ?? [];

  const structuredGroupKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const fact of visible) {
      if (fact.section !== '基本信息' && !FLAT.has(fact.section)) {
        keys.add(`${fact.section}::${fact.group}`);
      }
    }
    return [...keys];
  }, [visible]);

  const anyCollapsed = structuredGroupKeys.some((key) => collapsedGroups[key]);
  const toggleAllGroups = (collapse: boolean) => {
    if (!collapse) {
      setCollapsedGroups({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const key of structuredGroupKeys) next[key] = true;
    setCollapsedGroups(next);
  };

  const mergeBulletIntoPrevious = async (previous: Fact, current: Fact) => {
    if (!master) return;
    const mergedText = joinSegments(previous.text, current.text);
    const mergedSources = [...previous.sources];
    for (const src of current.sources) {
      if (!mergedSources.some((s) => s.file === src.file && s.location === src.location)) mergedSources.push(src);
    }
    const nextFacts = master.facts.map((fact) => {
      if (fact.id === previous.id) {
        return {
          ...fact,
          text: mergedText,
          sources: mergedSources,
          confirmed: true,
          provisional: false,
          note: EDITED_NOTE,
        };
      }
      if (fact.id === current.id) {
        return { ...fact, archived: true, note: '已合并入上一条' };
      }
      return fact;
    });
    setEdit(null);
    await save(nextFacts, `合并要点：${mergedText.slice(0, 30)}`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">母简历</h1>
          {master && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                共 {visible.length} 条
              </span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                已确认 {visible.filter((fact) => fact.confirmed).length}
              </span>
              {visible.some((fact) => !fact.confirmed || fact.provisional) && (
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                  待核准 {visible.filter((fact) => !fact.confirmed || fact.provisional).length}
                </span>
              )}
              <span
                title={master.note || `修订 v${master.revision}`}
                className="rounded-full border border-zinc-200 px-2 py-0.5 text-zinc-400 dark:border-zinc-800"
              >
                v{master.revision}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {structuredGroupKeys.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => toggleAllGroups(!anyCollapsed)}>
              {anyCollapsed ? '展开全部经历' : '收起全部经历'}
            </Button>
          )}
          <Button size="sm" onClick={() => setExportOpen(true)} disabled={busy || !master}>
            导出简历
          </Button>
          <Button variant="outline" size="sm" onClick={() => setBackupOpen(true)} disabled={busy}>
            数据备份与恢复
          </Button>
          <input
            ref={restoreInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void inspectBackupFile(file);
            }}
          />
        </div>
      </div>

      {error && (
        <Notice tone="error">
          {error}
          {error.includes('另一次保存') && (
            <Button variant="outline" size="xs" className="ml-2" onClick={() => void load()}>
              载入最新版本
            </Button>
          )}
        </Notice>
      )}
      {message && <Notice tone="ok">{message}</Notice>}

      {loaded && !onboardingDismissed && (
        <section className="rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">求职准备 3 步引导</h2>
              <p className="text-xs text-muted-foreground">
                母简历确认后，顺手设置职业画像即可去「岗位发现」精准排序或手动新建目标岗位。
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setOnboardingDismissed(true);
                try {
                  localStorage.setItem('cw_onboarding_dismissed', '1');
                } catch {
                  // ignore
                }
              }}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              收起引导
            </button>
          </div>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2
                  className={`h-4 w-4 shrink-0 ${
                    visible.some((f) => f.confirmed) ? 'text-emerald-600' : 'text-muted-foreground'
                  }`}
                />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">1. 导入并核准母简历</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {visible.some((f) => f.confirmed)
                      ? `已确认 ${visible.filter((f) => f.confirmed).length} 条真实经历`
                      : '在下方导入旧简历或粘贴文本'}
                  </div>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2
                  className={`h-4 w-4 shrink-0 ${
                    profileConfigured ? 'text-emerald-600' : 'text-muted-foreground'
                  }`}
                />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">2. 确认职业画像与方向</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {profileConfigured ? '已配置期望城市/方向' : '设置城市、薪资与主攻方向'}
                  </div>
                </div>
              </div>
              <Link
                href="/career/discover?openProfile=1"
                className="shrink-0 rounded border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
              >
                {profileConfigured ? '调整' : '立即配置'}
              </Link>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2
                  className={`h-4 w-4 shrink-0 ${
                    hasCareerJobs ? 'text-emerald-600' : 'text-muted-foreground'
                  }`}
                />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">3. 搜岗或新建目标岗位</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {hasCareerJobs ? '已有岗位池数据' : '按画像采集岗位或手动录 JD'}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 gap-1">
                <Link
                  href="/career/discover"
                  className="rounded bg-brand px-2 py-1 text-[11px] font-medium text-brand-foreground hover:bg-brand-hover"
                >
                  去发现岗
                </Link>
                <Link
                  href="/career/new"
                  className="rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground hover:bg-accent"
                >
                  录JD
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      {loaded && !master && (
        <div className="rounded-xl border-2 border-dashed border-zinc-200 px-6 py-10 text-center dark:border-zinc-700">
          <p className="text-zinc-700 dark:text-zinc-300">还没有母简历，请先导入旧简历或直接粘贴内容。</p>
          <p className="mt-1 text-sm text-zinc-500">支持 .docx、文字版 .pdf、.md/.txt。</p>
        </div>
      )}

      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <h2 className="mb-3 text-sm font-semibold text-zinc-800 dark:text-zinc-200">导入材料或补充内容</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
            选择文件（可多选）
          </Button>
          <input ref={fileInput} type="file" multiple accept=".docx,.pdf,.md,.txt" className="hidden" onChange={(event) => void previewFiles(event.target.files)} />
          <select
            aria-label="材料类型"
            className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
            value={context}
            onChange={(event) => setContext(event.target.value === 'project' ? 'project' : 'resume')}
          >
            <option value="resume">简历材料</option>
            <option value="project">项目说明（提取功能与验证）</option>
          </select>
        </div>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-zinc-600 dark:text-zinc-400">直接粘贴文字</summary>
          <div className="mt-2 space-y-2">
            <Textarea value={pasted} onChange={(event) => setPasted(event.target.value)} rows={5} placeholder={'支持 Markdown 或纯文本。用 # 标出章节（如 # 工作经历），## 标出一段经历，行首 - / 1. / • 表示要点。'} />
            <Button variant="outline" size="sm" disabled={busy || !pasted.trim()} onClick={() => void previewPasted()}>
              预览结构
            </Button>
          </div>
        </details>
        {queue.length > 0 && (
          <div className="mt-4 space-y-3 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900">
            <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              导入前结构核对：可直接检查分点识别结果，并在写入母简历前修正断行、标题层级或剔除杂行。
            </p>
            {queue.map((item, itemIdx) => {
              const summary = summarizePreview(item.facts);
              const isOpen = Boolean(previewExpanded[item.name]);
              return (
                <div key={item.name} className="rounded-lg border border-zinc-200 bg-white p-3 text-sm dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">{item.name}</span>
                      <span className="ml-2 text-xs text-zinc-500">
                        {summary.sections} 个章节 · {summary.groups} 段经历 · {summary.bullets} 条要点（共 {summary.total} 段）
                      </span>
                      {item.edited && <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-700 dark:bg-sky-950 dark:text-sky-300">已人工微调</span>}
                    </div>
                    {item.facts.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setPreviewExpanded((prev) => ({ ...prev, [item.name]: !isOpen }))}
                      >
                        {isOpen ? '收起预览明细' : '展开逐条核对'}
                      </Button>
                    )}
                  </div>
                  {item.warnings.length > 0 && <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">{item.warnings.join('；')}</div>}

                  {isOpen && item.facts.length > 0 && (
                    <ImportPreviewTree
                      facts={item.facts}
                      onMergeUp={(factIdx) => {
                        updateQueueFacts(itemIdx, (facts) => {
                          const cur = facts[factIdx];
                          if (!cur || cur.kind !== 'bullet' || cur._excluded) return facts;
                          let prevIdx = -1;
                          for (let j = factIdx - 1; j >= 0; j--) {
                            if (facts[j]._excluded) continue;
                            if (facts[j].section === cur.section && facts[j].group === cur.group && facts[j].kind === 'bullet') {
                              prevIdx = j;
                            }
                            break;
                          }
                          if (prevIdx < 0) return facts;
                          const prev = facts[prevIdx];
                          const mergedText = joinSegments(prev.text, cur.text);
                          const next = [...facts];
                          next[prevIdx] = { ...prev, text: mergedText };
                          next.splice(factIdx, 1);
                          return next;
                        });
                      }}
                      onToggleKind={(factIdx) => {
                        updateQueueFacts(itemIdx, (facts) =>
                          facts.map((fact, idx) =>
                            idx === factIdx
                              ? { ...fact, kind: fact.kind === 'header' ? 'bullet' : 'header' }
                              : fact,
                          ),
                        );
                      }}
                      onToggleExclude={(factIdx) => {
                        updateQueueFacts(itemIdx, (facts) =>
                          facts.map((fact, idx) => (idx === factIdx ? { ...fact, _excluded: !fact._excluded } : fact)),
                        );
                      }}
                    />
                  )}
                </div>
              );
            })}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={adopt} onChange={(event) => setAdopt(event.target.checked)} />
              <span>把其中没有冲突的段落当作我的原文（已确认，可用于岗位稿）。不勾选则全部先标为待核实。</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={provisionalLatest} onChange={(event) => setProvisionalLatest(event.target.checked)} disabled={!adopt} />
              <span>职称、时间、联系方式有不同写法时，先暂按最近修改的文件采用，并标为待我核准。数字口径不同的一律不采用，留给我选。</span>
            </label>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => void confirmImport()}>
                确认导入 {queue.length} 份
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setQueue([])}>
                取消
              </Button>
            </div>
          </div>
        )}
      </section>

      {loaded && (
        <>
          {master && (openConflicts.length > 0 || settled.length > 0) && (
            <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900 dark:bg-amber-950/30">
              <h2 className="text-sm font-semibold text-amber-900 dark:text-amber-200">需要你核准的写法（{openConflicts.length}）</h2>
              <p className="mb-3 text-xs text-amber-800/80 dark:text-amber-300/80">材料里对同一件事有不同说法。核准一次后，之后的岗位稿都用你选的写法；没核准的数字口径不会进入自动稿。</p>
              <div className="space-y-4">
                {openConflicts.map((conflict) => (
                  <ConflictCard key={conflict.id} conflict={conflict} facts={master.facts} disabled={busy} onResolved={load} />
                ))}
              </div>
              {settled.length > 0 && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs text-amber-800 dark:text-amber-300">已核准（{settled.length}），点击可改选</summary>
                  <div className="mt-2 space-y-4">
                    {settled.map((conflict) => (
                      <ConflictCard key={conflict.id} conflict={conflict} facts={master.facts} disabled={busy} onResolved={load} />
                    ))}
                  </div>
                </details>
              )}
            </section>
          )}

          <section className="space-y-6">
            {SECTIONS.map((section) => {
              const sectionFacts = visible.filter((fact) => fact.section === section);
              const isBasic = section === '基本信息';
              const isFlat = FLAT.has(section);
              const isAdding = addingSection === section;
              const existingGroups = Array.from(
                new Set(sectionFacts.map((fact) => fact.group).filter(Boolean)),
              );
              return (
                <div key={section} className="space-y-2.5">
                  <div className="flex items-center justify-between border-b border-zinc-200 pb-1.5 dark:border-zinc-800">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold tracking-wide text-zinc-700 dark:text-zinc-300">{section}</h2>
                      <Button
                        type="button"
                        variant={isAdding ? 'secondary' : 'outline'}
                        size="xs"
                        disabled={busy}
                        onClick={() => setAddingSection((cur) => (cur === section ? null : section))}
                        className="h-6 px-2 text-[11px]"
                      >
                        <Plus className="mr-0.5 h-3 w-3" />
                        {isAdding ? '收起新增' : '新增'}
                      </Button>
                    </div>
                    <span className="text-xs text-zinc-400">{sectionFacts.length} 条</span>
                  </div>

                  {isAdding && (
                    <SectionAdder
                      section={section}
                      existingGroups={existingGroups}
                      revision={master?.revision ?? 0}
                      disabled={busy}
                      onAdded={async () => {
                        setMessage(`已新增到「${section}」`);
                        await load();
                      }}
                      onClose={() => setAddingSection(null)}
                    />
                  )}

                  {isBasic ? (
                    <BasicInfoGrid
                      facts={sectionFacts}
                      expanded={expanded}
                      edit={edit}
                      highlightedFactId={highlightedFactId}
                      onExpand={setExpanded}
                      onEdit={setEdit}
                      onSave={async (id, text) => {
                        await change(id, { text, confirmed: true, provisional: false, note: EDITED_NOTE }, `修改信息：${text.slice(0, 30)}`);
                        setEdit(null);
                      }}
                      onToggleConfirm={(fact) => void change(fact.id, { confirmed: !fact.confirmed, provisional: false }, fact.confirmed ? `标为待核实：${fact.text.slice(0, 30)}` : `确认段落：${fact.text.slice(0, 30)}`)}
                      onHide={(fact) => void change(fact.id, { archived: true }, `隐藏段落：${fact.text.slice(0, 30)}`)}
                    />
                  ) : isFlat ? (
                    <FlatFactList
                      facts={sectionFacts}
                      expanded={expanded}
                      edit={edit}
                      highlightedFactId={highlightedFactId}
                      onExpand={setExpanded}
                      onEdit={setEdit}
                      onSave={async (id, text) => {
                        await change(id, { text, confirmed: true, provisional: false, note: EDITED_NOTE }, `修改段落：${text.slice(0, 30)}`);
                        setEdit(null);
                      }}
                      onToggleConfirm={(fact) => void change(fact.id, { confirmed: !fact.confirmed, provisional: false }, fact.confirmed ? `标为待核实：${fact.text.slice(0, 30)}` : `确认段落：${fact.text.slice(0, 30)}`)}
                      onHide={(fact) => void change(fact.id, { archived: true }, `隐藏段落：${fact.text.slice(0, 30)}`)}
                    />
                  ) : (
                    <ExperienceCardList
                      section={section}
                      facts={sectionFacts}
                      revision={master?.revision ?? 0}
                      busy={busy}
                      collapsedGroups={collapsedGroups}
                      onToggleCollapse={(key) => setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }))}
                      expanded={expanded}
                      edit={edit}
                      highlightedFactId={highlightedFactId}
                      onExpand={setExpanded}
                      onEdit={setEdit}
                      onSave={async (id, text) => {
                        await change(id, { text, confirmed: true, provisional: false, note: EDITED_NOTE }, `修改段落：${text.slice(0, 30)}`);
                        setEdit(null);
                      }}
                      onApplyBatch={async (updates, groupName) => {
                        if (!master || updates.length === 0) return;
                        const map = new Map(updates.map((u) => [u.id, u.text]));
                        const nextFacts = master.facts.map((fact) =>
                          map.has(fact.id)
                            ? { ...fact, text: map.get(fact.id)!, confirmed: true, provisional: false, note: EDITED_NOTE }
                            : fact,
                        );
                        await save(nextFacts, `整段优化「${groupName.slice(0, 24)}」${updates.length} 条`);
                      }}
                      onMergePrevious={mergeBulletIntoPrevious}
                      onAdded={load}
                      onToggleConfirm={(fact) => void change(fact.id, { confirmed: !fact.confirmed, provisional: false }, fact.confirmed ? `标为待核实：${fact.text.slice(0, 30)}` : `确认段落：${fact.text.slice(0, 30)}`)}
                      onHide={(fact) => void change(fact.id, { archived: true }, `隐藏段落：${fact.text.slice(0, 30)}`)}
                    />
                  )}
                </div>
              );
            })}
          </section>

          {hidden.length > 0 && (
            <section>
              <Button variant="ghost" size="sm" onClick={() => setShowHidden((value) => !value)}>
                {showHidden ? '收起' : '展开'}已隐藏的段落（{hidden.length}）
              </Button>
              {showHidden && (
                <div className="mt-2 space-y-1">
                  {hidden.map((fact) => (
                    <div key={fact.id} className="flex items-start gap-3 rounded-md px-2 py-1.5 text-sm text-zinc-500">
                      <span className="flex-1 line-through decoration-zinc-300">{fact.text}</span>
                      <span className="shrink-0 text-xs">{fact.note}</span>
                      <Button variant="outline" size="xs" disabled={busy} onClick={() => void change(fact.id, { archived: false }, `恢复段落：${fact.text.slice(0, 30)}`)}>
                        恢复显示
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      <MasterExportModal
        open={exportOpen}
        facts={master?.facts ?? []}
        onClose={() => setExportOpen(false)}
        onDone={(msg) => setMessage(msg)}
      />

      {backupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-2xl space-y-4 rounded-2xl bg-white p-5 shadow-xl dark:border dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">工作台全量备份与恢复</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  全量备份覆盖母简历、目标岗位、草稿、定稿、投递台账、发现岗位与收藏、投递队列、参考素材、求职方向与技能成长，不含模型密钥。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setBackupOpen(false);
                  setPendingRestore(null);
                }}
                className="text-sm text-zinc-500 hover:text-zinc-900"
              >
                关闭
              </button>
            </div>

            {backupCounts && (
              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">当前本机各类数据统计</div>
                <div className="grid grid-cols-2 gap-1.5 text-xs text-zinc-600 sm:grid-cols-3 dark:text-zinc-400">
                  <div>母简历修订：{backupCounts.revisions}（{backupCounts.facts} 段）</div>
                  <div>目标岗位：{backupCounts.jobs}</div>
                  <div>岗位草稿：{backupCounts.drafts}</div>
                  <div>已定稿件：{backupCounts.finals}</div>
                  <div>投递台账：{backupCounts.applications}</div>
                  <div>发现岗位：{backupCounts.discoveredJobs}（收藏 {backupCounts.shortlistedJobs}）</div>
                  <div>投递队列：{backupCounts.deliveryQueue}</div>
                  <div>参考素材：{backupCounts.referenceMaterials}</div>
                  <div>求职方向：{backupCounts.targetDirections}（自定义 {backupCounts.customDirections}）</div>
                  <div>技能成长：{backupCounts.skillsGrowth}</div>
                  <div>搜岗规则：{backupCounts.hasDiscoverySettings ? '已配置' : '默认'}</div>
                </div>
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button size="sm" disabled={busy} onClick={() => void exportBackup('bundle')}>
                    导出全量备份（含全部求职数据）
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy || !master} onClick={() => void exportBackup('master')}>
                    仅备份母简历
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => restoreInput.current?.click()}>
                    选择备份文件恢复…
                  </Button>
                </div>
              </div>
            )}

            {pendingRestore && (
              <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/50 p-3 dark:border-sky-900 dark:bg-sky-950/30">
                <div className="text-xs font-semibold text-sky-900 dark:text-sky-200">
                  待恢复备份文件：{pendingRestore.fileName}（{pendingRestore.isBundle ? '全量备份' : '母简历备份'}）
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-xs text-zinc-700 sm:grid-cols-3 dark:text-zinc-300">
                  <div>母简历修订：{pendingRestore.counts.revisions ?? 0}（{pendingRestore.counts.facts ?? 0} 段）</div>
                  {pendingRestore.isBundle && (
                    <>
                      <div>目标岗位：{pendingRestore.counts.jobs ?? 0}</div>
                      <div>岗位草稿：{pendingRestore.counts.drafts ?? 0}</div>
                      <div>已定稿件：{pendingRestore.counts.finals ?? 0}</div>
                      <div>投递台账：{pendingRestore.counts.applications ?? 0}</div>
                      <div>
                        发现岗位：{pendingRestore.counts.discoveredJobs ?? 0}（收藏 {pendingRestore.counts.shortlistedJobs ?? 0}）
                      </div>
                      <div>投递队列：{pendingRestore.counts.deliveryQueue ?? 0}</div>
                      <div>参考素材：{pendingRestore.counts.referenceMaterials ?? 0}</div>
                      <div>
                        求职方向：{pendingRestore.counts.targetDirections ?? 0}（自定义 {pendingRestore.counts.customDirections ?? 0}）
                      </div>
                      <div>技能成长：{pendingRestore.counts.skillsGrowth ?? 0}</div>
                      <div>搜岗规则：{pendingRestore.counts.hasDiscoverySettings ? '含配置' : '无'}</div>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {pendingRestore.isBundle && (
                    <Button size="sm" disabled={busy} onClick={() => void executeRestore('all')}>
                      确认恢复全部工作台数据
                    </Button>
                  )}
                  <Button
                    variant={pendingRestore.isBundle ? 'outline' : 'default'}
                    size="sm"
                    disabled={busy}
                    onClick={() => void executeRestore('master')}
                  >
                    仅恢复母简历历史
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPendingRestore(null)}>
                    取消选择
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ImportPreviewTree(props: {
  facts: PreviewFact[];
  onMergeUp: (index: number) => void;
  onToggleKind: (index: number) => void;
  onToggleExclude: (index: number) => void;
}) {
  const { facts } = props;
  const sections: Array<{ section: string; indices: number[] }> = [];
  facts.forEach((fact, idx) => {
    const existing = sections.find((s) => s.section === fact.section);
    if (existing) existing.indices.push(idx);
    else sections.push({ section: fact.section, indices: [idx] });
  });

  return (
    <div className="mt-3 max-h-[420px] space-y-3 overflow-y-auto border-t border-zinc-100 pt-3 dark:border-zinc-800">
      {sections.map((sec) => {
        let bulletCounter = 0;
        let lastActiveGroup = '';
        return (
          <div key={sec.section} className="space-y-1">
            <div className="text-xs font-semibold text-zinc-500">{sec.section}</div>
            <div className="space-y-1 pl-2">
              {sec.indices.map((idx, pos) => {
                const fact = facts[idx];
                const excluded = Boolean(fact._excluded);
                const prevIdx = pos > 0 ? sec.indices[pos - 1] : -1;
                const prevFact = prevIdx >= 0 ? facts[prevIdx] : null;
                const canMergeUp =
                  !excluded &&
                  fact.kind === 'bullet' &&
                  Boolean(prevFact && !prevFact._excluded && prevFact.kind === 'bullet' && prevFact.group === fact.group);
                if (!excluded && fact.kind === 'header') {
                  bulletCounter = 0;
                  lastActiveGroup = fact.group;
                } else if (!excluded && fact.kind === 'bullet') {
                  if (fact.group !== lastActiveGroup) {
                    bulletCounter = 0;
                    lastActiveGroup = fact.group;
                  }
                  bulletCounter += 1;
                }
                const canToggleKind = !excluded && fact.section !== '基本信息' && !FLAT.has(fact.section);

                return (
                  <div
                    key={`${idx}-${fact.id}`}
                    className={`flex items-start gap-2 rounded-md border px-2 py-1.5 text-xs ${
                      excluded
                        ? 'border-zinc-100 bg-zinc-50 text-zinc-400 line-through dark:border-zinc-900 dark:bg-zinc-900/40'
                        : fact.kind === 'header'
                          ? 'border-zinc-200 bg-zinc-50 font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100'
                          : 'border-transparent bg-white text-zinc-700 hover:bg-zinc-50 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900/40'
                    }`}
                  >
                    <span className="mt-0.5 shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {fact.kind === 'header' ? '经历' : fact.kind === 'field' ? '字段' : `点 ${bulletCounter}`}
                    </span>
                    <div className="min-w-0 flex-1 leading-5">{fact.kind === 'bullet' ? renderLeadText(fact.text) : fact.text}</div>
                    <div className="flex shrink-0 items-center gap-1">
                      {canMergeUp && (
                        <button
                          type="button"
                          onClick={() => props.onMergeUp(idx)}
                          className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300"
                          title="把误断行的这一条并回上一条要点"
                        >
                          并入上条
                        </button>
                      )}
                      {canToggleKind && (
                        <button
                          type="button"
                          onClick={() => props.onToggleKind(idx)}
                          className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300"
                        >
                          {fact.kind === 'header' ? '改为要点' : '设为经历标题'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => props.onToggleExclude(idx)}
                        className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400"
                      >
                        {excluded ? '恢复' : '排除'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ConflictCard({ conflict, facts, disabled, onResolved }: { conflict: Conflict; facts: Fact[]; disabled: boolean; onResolved: () => Promise<void> }) {
  const [choice, setChoice] = useState<string>(conflict.chosenFactId ? facts.find((fact) => fact.id === conflict.chosenFactId && conflict.candidates.some((c) => c.factIds.includes(fact.id)))?.id ?? '' : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = choice ? conflict.candidates.find((candidate) => candidate.factIds.includes(choice)) : undefined;

  const submit = async () => {
    if (!chosen) return;
    setBusy(true);
    setError('');
    try {
      await post('/api/career/master/resolve', { conflictId: conflict.id, factIds: chosen.factIds });
      await onResolved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-amber-200 bg-white p-3 dark:border-amber-900 dark:bg-zinc-950">
      <div className="mb-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
        {conflict.subject} <span className="ml-2 text-xs font-normal text-amber-700 dark:text-amber-400">{CONFLICT_TYPE[conflict.type]}</span>
      </div>
      <div className="space-y-1.5">
        {conflict.candidates.map((candidate) => {
          const id = candidate.factIds[0];
          const provisional = facts.find((fact) => fact.id === id)?.provisional;
          return (
            <label key={id} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-amber-50 dark:hover:bg-amber-950/40">
              <input type="radio" name={conflict.id} className="mt-1" checked={choice === id} onChange={() => setChoice(id)} />
              <span className="flex-1">
                <span className="text-zinc-900 dark:text-zinc-100">{candidate.text}</span>
                <span className="block text-xs font-normal text-zinc-500">
                  {candidate.sources.map((source) => `${source.file} ${source.location}`).join('；')}
                  {provisional ? ' · 当前暂用这种写法' : ''}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {conflict.type === 'metric' && <p className="mt-2 text-xs text-zinc-500">两个版本的数字不同。选你认为正确的那个；另一种写法会被收起，不再出现在自动稿里。</p>}
      {error && <Notice tone="error">{error}</Notice>}
      <Button className="mt-2" size="sm" disabled={disabled || busy || !chosen} onClick={() => void submit()}>
        采用这种写法
      </Button>
    </div>
  );
}

interface RowCommonProps {
  expanded: string | null;
  edit: { id: string; text: string } | null;
  highlightedFactId?: string | null;
  onExpand: (id: string | null) => void;
  onEdit: (edit: { id: string; text: string } | null) => void;
  onSave: (id: string, text: string) => Promise<void>;
  onToggleConfirm: (fact: Fact) => void;
  onHide: (fact: Fact) => void;
}

function BasicInfoGrid(props: { facts: Fact[] } & RowCommonProps) {
  if (props.facts.length === 0) return <p className="px-2 py-1 text-sm text-zinc-400">（暂无内容）</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {props.facts.map((fact) => (
        <div key={fact.id} className="rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
          <FactRow fact={fact} siblingBullets={[]} {...props} />
        </div>
      ))}
    </div>
  );
}

function FlatFactList(props: { facts: Fact[] } & RowCommonProps) {
  if (props.facts.length === 0) return <p className="px-2 py-1 text-sm text-zinc-400">（暂无内容）</p>;
  return (
    <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-900 dark:border-zinc-800 dark:bg-zinc-950">
      {props.facts.map((fact, idx) => (
        <div key={fact.id} className="px-3 py-2">
          <FactRow
            fact={fact}
            bulletNumber={fact.kind === 'bullet' ? idx + 1 : undefined}
            siblingBullets={props.facts.filter((f) => f.id !== fact.id && f.kind === 'bullet').map((f) => f.text)}
            {...props}
          />
        </div>
      ))}
    </div>
  );
}

interface ExperienceGroupBucket {
  group: string;
  headers: Fact[];
  bullets: Fact[];
}

function ExperienceCardList(
  props: {
    section: string;
    facts: Fact[];
    revision: number;
    busy: boolean;
    collapsedGroups: Record<string, boolean>;
    onToggleCollapse: (key: string) => void;
    onApplyBatch: (updates: Array<{ id: string; text: string }>, groupName: string) => Promise<void>;
    onMergePrevious: (previous: Fact, current: Fact) => Promise<void>;
    onAdded: () => Promise<void>;
  } & RowCommonProps,
) {
  const { facts, section } = props;
  if (facts.length === 0) return <p className="px-2 py-1 text-sm text-zinc-400">（暂无内容）</p>;

  const buckets: ExperienceGroupBucket[] = [];
  const byGroup = new Map<string, ExperienceGroupBucket>();
  for (const fact of facts) {
    let bucket = byGroup.get(fact.group);
    if (!bucket) {
      bucket = { group: fact.group, headers: [], bullets: [] };
      byGroup.set(fact.group, bucket);
      buckets.push(bucket);
    }
    if (fact.kind === 'header') bucket.headers.push(fact);
    else bucket.bullets.push(fact);
  }

  return (
    <div className="space-y-3">
      {buckets.map((bucket) => (
        <ExperienceCard
          key={`${section}::${bucket.group}`}
          section={section}
          bucket={bucket}
          revision={props.revision}
          busy={props.busy}
          collapsed={Boolean(props.collapsedGroups[`${section}::${bucket.group}`])}
          onToggleCollapse={() => props.onToggleCollapse(`${section}::${bucket.group}`)}
          expanded={props.expanded}
          edit={props.edit}
          onExpand={props.onExpand}
          onEdit={props.onEdit}
          onSave={props.onSave}
          onApplyBatch={(updates) => props.onApplyBatch(updates, bucket.group)}
          onMergePrevious={props.onMergePrevious}
          onAdded={props.onAdded}
          onToggleConfirm={props.onToggleConfirm}
          onHide={props.onHide}
        />
      ))}
    </div>
  );
}

function ExperienceCard(
  props: {
    section: string;
    bucket: ExperienceGroupBucket;
    revision: number;
    busy: boolean;
    collapsed: boolean;
    onToggleCollapse: () => void;
    onApplyBatch: (updates: Array<{ id: string; text: string }>) => Promise<void>;
    onMergePrevious: (previous: Fact, current: Fact) => Promise<void>;
    onAdded: () => Promise<void>;
  } & RowCommonProps,
) {
  const { bucket, section, collapsed } = props;
  const [groupOptimizing, setGroupOptimizing] = useState(false);
  const [addingBullet, setAddingBullet] = useState(false);
  const [newText, setNewText] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');

  const unconfirmedCount = [...bucket.headers, ...bucket.bullets].filter((f) => !f.confirmed || f.provisional).length;

  const submitNewBullet = async () => {
    if (!newText.trim()) return;
    setAddBusy(true);
    setAddError('');
    try {
      await post('/api/career/master/append', {
        baseRevision: props.revision,
        section,
        group: bucket.group,
        kind: 'bullet',
        text: newText.trim(),
      });
      setNewText('');
      setAddingBullet(false);
      await props.onAdded();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : '添加失败');
    } finally {
      setAddBusy(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-950">
      <div className="border-b border-zinc-200 bg-zinc-50/85 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={props.onToggleCollapse}
              className="rounded p-0.5 text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
              title={collapsed ? '展开要点' : '收起要点'}
            >
              {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
            <div className="min-w-0 flex-1">
              {bucket.headers.length > 0 ? (
                <div className="space-y-1">
                  {bucket.headers.map((header) => (
                    <FactRow key={header.id} fact={header} siblingBullets={[]} {...props} />
                  ))}
                </div>
              ) : (
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{bucket.group}</span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-zinc-200/80 px-2 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {bucket.bullets.length} 条要点
            </span>
            {unconfirmedCount > 0 && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                {unconfirmedCount} 待核
              </span>
            )}
            {bucket.bullets.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-6 border-sky-200 bg-white px-2 text-[11px] text-sky-700 hover:bg-sky-50 dark:border-sky-800 dark:bg-zinc-950 dark:text-sky-300"
                onClick={() => {
                  if (collapsed) props.onToggleCollapse();
                  setGroupOptimizing((v) => !v);
                }}
              >
                <Layers className="mr-1 h-3 w-3" />
                整段 AI 优化
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 px-2 text-[11px] text-zinc-600 dark:text-zinc-300"
              onClick={() => {
                if (collapsed) props.onToggleCollapse();
                setAddingBullet((v) => !v);
              }}
            >
              <Plus className="mr-0.5 h-3 w-3" />
              添要点
            </Button>
          </div>
        </div>
      </div>

      {!collapsed && groupOptimizing && bucket.bullets.length > 0 && (
        <ExperienceGroupOptimizer
          section={section}
          group={bucket.group}
          bullets={bucket.bullets.map((b) => ({ id: b.id, text: b.text }))}
          onApplyBatch={async (updates) => {
            await props.onApplyBatch(updates);
            setGroupOptimizing(false);
          }}
          onClose={() => setGroupOptimizing(false)}
        />
      )}

      {!collapsed && (
        <div className="divide-y divide-zinc-100 dark:divide-zinc-900">
          {bucket.bullets.map((bullet, idx) => (
            <div key={bullet.id} className="px-4 py-2.5 pl-6">
              <FactRow
                fact={bullet}
                bulletNumber={idx + 1}
                previousBullet={idx > 0 ? bucket.bullets[idx - 1] : undefined}
                siblingBullets={bucket.bullets.filter((other) => other.id !== bullet.id).map((other) => other.text)}
                onMergePrevious={props.onMergePrevious}
                expanded={props.expanded}
                edit={props.edit}
                highlightedFactId={props.highlightedFactId}
                onExpand={props.onExpand}
                onEdit={props.onEdit}
                onSave={props.onSave}
                onToggleConfirm={props.onToggleConfirm}
                onHide={props.onHide}
              />
            </div>
          ))}
          {bucket.bullets.length === 0 && !addingBullet && (
            <p className="px-6 py-2.5 text-xs text-zinc-400">这段经历下暂无要点，可点右上角「+ 添要点」补充。</p>
          )}
        </div>
      )}

      {!collapsed && addingBullet && (
        <div className="border-t border-zinc-100 bg-zinc-50/60 px-6 py-3 dark:border-zinc-900 dark:bg-zinc-900/40">
          <Textarea
            rows={2}
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            placeholder={`为「${bucket.group}」新增一条要点（支持“小标题：具体动作与结果”格式）`}
          />
          {addError && <p className="mt-1 text-xs text-rose-600">{addError}</p>}
          <div className="mt-2 flex items-center gap-2">
            <Button type="button" size="xs" disabled={props.busy || addBusy || !newText.trim()} onClick={() => void submitNewBullet()}>
              {addBusy ? '保存中…' : '保存到这段经历'}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => { setAddingBullet(false); setNewText(''); }}>
              取消
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function FactRow({
  fact,
  bulletNumber,
  previousBullet,
  siblingBullets = [],
  expanded,
  edit,
  highlightedFactId,
  onExpand,
  onEdit,
  onSave,
  onMergePrevious,
  onToggleConfirm,
  onHide,
}: {
  fact: Fact;
  bulletNumber?: number;
  previousBullet?: Fact;
  siblingBullets?: string[];
  onMergePrevious?: (previous: Fact, current: Fact) => Promise<void>;
} & RowCommonProps) {
  const [saving, setSaving] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const open = expanded === fact.id;
  const editing = edit?.id === fact.id;
  const isHighlighted = Boolean(highlightedFactId && highlightedFactId === fact.id);

  return (
    <div
      data-fact-id={fact.id}
      className={`${fact.kind === 'header' ? 'font-semibold text-zinc-900 dark:text-zinc-100' : 'text-zinc-800 dark:text-zinc-200'} ${isHighlighted ? 'rounded-md bg-brand-muted/25 p-1.5 ring-2 ring-brand/40' : ''}`}
    >
      {editing ? (
        <div className="space-y-2">
          <Textarea autoFocus value={edit!.text} rows={3} onChange={(event) => onEdit({ id: fact.id, text: event.target.value })} />
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              disabled={saving || !edit!.text.trim()}
              onClick={async () => {
                setSaving(true);
                await onSave(fact.id, edit!.text);
                setSaving(false);
              }}
            >
              保存修改
            </Button>
            {fact.kind === 'bullet' && (
              <Button size="xs" variant="outline" onClick={() => setOptimizing((v) => !v)}>
                AI 优化
              </Button>
            )}
            {fact.kind === 'bullet' && previousBullet && onMergePrevious && (
              <Button
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  await onMergePrevious(previousBullet, fact);
                  setSaving(false);
                }}
              >
                <Merge className="mr-1 h-3 w-3" />
                与上一条合并
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => { setOptimizing(false); onEdit(null); }}>
              取消
            </Button>
          </div>
          {optimizing && (
            <ExperienceOptimizer
              text={edit!.text}
              section={fact.section}
              group={fact.group}
              siblingBullets={siblingBullets}
              onApply={(optimized) => {
                onEdit({ id: fact.id, text: optimized });
                setOptimizing(false);
              }}
              onClose={() => setOptimizing(false)}
            />
          )}
        </div>
      ) : (
        <div>
          <div className="flex items-start gap-2.5">
            {bulletNumber !== undefined && (
              <span className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                {bulletNumber}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className={fact.kind === 'header' ? 'text-sm font-semibold leading-6' : 'text-sm leading-6'}>
                {fact.kind === 'bullet' ? renderLeadText(fact.text) : fact.text}
                {(fact.provisional || (fact.note && fact.note !== '既有简历原文')) && (
                  <span className="ml-2 text-xs font-normal text-zinc-400">{fact.note}</span>
                )}
              </div>
              {open && (
                <div className="mt-1">
                  <Sources sources={fact.sources} delivery={fact.kind === 'bullet' ? fact.delivery : undefined} />
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <StatusBadge fact={fact} />
              {fact.kind === 'bullet' && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 px-1.5 text-[11px] text-sky-700 hover:bg-sky-50 dark:text-sky-300"
                  title="结合整段上下文进行 AI 优化"
                  onClick={() => setOptimizing((v) => !v)}
                >
                  AI 优化
                </Button>
              )}
              <Button variant="ghost" size="icon-xs" title={open ? '收起来源' : '查看来源'} onClick={() => onExpand(open ? null : fact.id)}>
                {open ? '▲' : '▼'}
              </Button>
              <Button variant="ghost" size="icon-xs" title="修改这段文字" onClick={() => onEdit({ id: fact.id, text: fact.text })}>
                ✎
              </Button>
              {!fact.provisional && (
                <Button variant="ghost" size="icon-xs" title={fact.confirmed ? '标为待核实：岗位稿不再使用' : '确认：岗位稿可以使用'} onClick={() => onToggleConfirm(fact)}>
                  {fact.confirmed ? '✓' : '○'}
                </Button>
              )}
              <Button variant="ghost" size="icon-xs" title="从母简历隐藏（可恢复）" onClick={() => onHide(fact)}>
                ×
              </Button>
            </div>
          </div>
          {optimizing && (
            <ExperienceOptimizer
              text={fact.text}
              section={fact.section}
              group={fact.group}
              siblingBullets={siblingBullets}
              onApply={async (optimized) => {
                await onSave(fact.id, optimized);
                setOptimizing(false);
              }}
              onClose={() => setOptimizing(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}
