'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Link } from '@/i18n/routing';
import { del, downloadFinal, hasModel, modelHeaders, patch, post, put, request } from '@/lib/career/client';
import type { DeliveryQueueResponse } from '@/lib/career/delivery-types';
import type { Requirement } from '@/lib/career/types';
import type { CareerProfileSaveResult, ProfileCascadeReport } from '@/lib/career/matching/types';
import {
  DISCOVERY_STATUS_META,
  FIT_LEVEL_META,
  type DiscoveredJobView,
  type DiscoveryInterviewMode,
  type DiscoveryJobStatus,
  type DiscoveryListResponse,
  type DiscoveryPlatformConfig,
  type DiscoverySettingsView,
  type MatchEvidenceRef,
} from '@/lib/career/discovery-types';
import { DeliveryQueuePanel } from './delivery-queue-panel';
import { CareerProfileDrawer } from './career-profile-drawer';
import { DiscoveryVisualBoard } from './discovery-visual-board';
import { MaterialDetailDrawer } from './material-detail-drawer';

type ImportTab = 'text' | 'file' | 'getjobs_db' | 'single';

const DISPLAY_PUA_RE = /[\uE000-\uF8FF]/;
const DISPLAY_PUA_GLOBAL_RE = /[\uE000-\uF8FF]+/g;
const DISPLAY_TRAILING_SALARY_RE =
  /\s*(?:\d+\s*[-~～]\s*\d+\s*[kKwW万](?:\s*[·•]\s*\d+\s*薪)?|[-~～]+\s*[kKwW万]?(?:\s*[·•]\s*\d*\s*薪)?|[kKwW万]\s*[·•]\s*\d*\s*薪)\s*$/u;

function cleanDisplaySalary(salary?: string): string {
  const s = (salary ?? '').replace(/\s+/g, ' ').trim();
  if (!s || DISPLAY_PUA_RE.test(s)) return '';
  return s;
}

function cleanDisplayTitle(title: string, salary?: string): string {
  let out = (title ?? '').replace(/\s+/g, ' ').trim();
  const sal = (salary ?? '').replace(/\s+/g, ' ').trim();
  if (sal && out.endsWith(sal) && out.length > sal.length) {
    out = out.slice(0, out.length - sal.length).trim();
  }
  if (DISPLAY_PUA_RE.test(out)) {
    out = out.replace(DISPLAY_PUA_GLOBAL_RE, '').replace(/\s+/g, ' ').trim();
  }
  return out.replace(DISPLAY_TRAILING_SALARY_RE, '').replace(/\s+/g, ' ').trim() || title;
}

function jobReasonSummary(job: DiscoveredJobView): string {
  if (job.filterReasons.length > 0) {
    return `拦截：${job.filterReasons[0]}`;
  }
  const ai = job.lensEvaluation?.aiReview;
  if (ai && !ai.stale && ai.verdictLabel) {
    return `${ai.verdictLabel}${ai.matchedStrengths[0] ? ` · ${ai.matchedStrengths[0]}` : ''}`;
  }
  if (!job.jd.trim() && job.requirements.length === 0) {
    return '⚠ 未采集到 JD，补齐后可核验硬凭证与技能缺口';
  }
  const parts: string[] = [];
  if (job.highlights.length > 0) parts.push(`✓ 命中 ${job.highlights[0]}`);
  if (job.missingSkills.length > 0) parts.push(`⚠ 缺 ${job.missingSkills.slice(0, 2).join('、')}`);
  else if (job.unverifiedThresholds.length > 0) parts.push(`⚠ ${job.unverifiedThresholds[0]}`);
  if (parts.length > 0) return parts.join(' ｜ ');
  const prefGap = job.lensEvaluation?.dimensions.find((d) => d.id === 'preference_fit')?.gaps[0];
  if (prefGap) return `⚠ ${prefGap}`;
  return job.lensEvaluation?.dimensions[0]?.summary || '已对照母简历完成基础评估';
}

function resumeVersionBadge(job: DiscoveredJobView): { label: string; cls: string } {
  if (job.latestFinalId) {
    const v = job.latestFinalVersion ? ` v${job.latestFinalVersion}` : '';
    return {
      label: `定稿${v} · 可直投`,
      cls: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300',
    };
  }
  if (job.latestDraftId) {
    const v = job.latestDraftVersion ? ` v${job.latestDraftVersion}` : '';
    return {
      label: `草稿${v}`,
      cls: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-300',
    };
  }
  return {
    label: '尚未建稿',
    cls: 'border-border bg-muted/60 text-muted-foreground',
  };
}

export function DiscoverPage() {
  const [data, setData] = useState<DiscoveryListResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [includeFiltered, setIncludeFiltered] = useState(true);
  const [activeLensId, setActiveLensId] = useState<string>('');
  const [directionFilter, setDirectionFilter] = useState<string>('all');
  const [quadrantFilter, setQuadrantFilter] = useState<string>('all');
  const [tierFilter, setTierFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [showProfileDrawer, setShowProfileDrawer] = useState(false);
  const [inspectMaterialId, setInspectMaterialId] = useState<string | null>(null);

  // Collapsible workbench sections (collapsed by default to keep first screen focused on job triage)
  const [showCollector, setShowCollector] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [showQueue, setShowQueue] = useState(false);

  // Batch multi-select state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [droppedAlert, setDroppedAlert] = useState<ProfileCascadeReport['shortlistedDropped']>([]);
  const [queueData, setQueueData] = useState<DeliveryQueueResponse | null>(null);

  // Import Modal
  const [showImport, setShowImport] = useState(false);
  const [importTab, setImportTab] = useState<ImportTab>('text');
  const [importPlatform, setImportPlatform] = useState('boss');
  const [importText, setImportText] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [singleJob, setSingleJob] = useState({
    company: '',
    title: '',
    salary: '',
    city: '',
    hrActive: '',
    url: '',
    jd: '',
  });

  // Settings Modal
  const [showSettings, setShowSettings] = useState(false);
  const [draftSettings, setDraftSettings] = useState<DiscoverySettingsView | null>(null);
  const [newCompanyBlock, setNewCompanyBlock] = useState('');
  const [newKeywordBlock, setNewKeywordBlock] = useState('');
  const [newCustomPlatform, setNewCustomPlatform] = useState({
    id: '',
    name: '',
    baseUrl: '',
    dailyLimit: 60,
  });

  // Greeting editor & inline JD completion for selected job
  const [greetingText, setGreetingText] = useState('');
  const [greetingHint, setGreetingHint] = useState<string | null>(null);
  const [editingJd, setEditingJd] = useState(false);
  const [jdDraft, setJdDraft] = useState('');
  const jdEditorSectionRef = useRef<HTMLDivElement | null>(null);
  const jdTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [expandedEvidenceKey, setExpandedEvidenceKey] = useState<string | null>(null);
  const [expandedEvidenceFacts, setExpandedEvidenceFacts] = useState<MatchEvidenceRef[]>([]);

  // Live Electron Discovery Browser state (hydrated client-side)
  const [hasDesktopDiscovery, setHasDesktopDiscovery] = useState(false);
  const [livePlatform, setLivePlatform] = useState('boss');
  const [liveCity, setLiveCity] = useState('');
  const [liveKeyword, setLiveKeyword] = useState('');
  const [liveMaxCount, setLiveMaxCount] = useState(15);
  const [liveEnrichDetails, setLiveEnrichDetails] = useState(true);
  const [liveSessions, setLiveSessions] = useState<
    Array<{ platform: string; loggedIn: boolean; windowOpen: boolean }>
  >([]);
  const [liveProgress, setLiveProgress] = useState<{
    phase: string;
    message: string;
    collected: number;
    enriched: number;
    total?: number;
  } | null>(null);
  const [liveAlert, setLiveAlert] = useState<string | null>(null);

  const urlHydratedRef = useRef(false);
  const preferredSelRef = useRef<string | null>(null);

  // Hydrate initial filters & context from URL query on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const lens = sp.get('lens');
    const dir = sp.get('dir');
    const st = sp.get('status');
    const plat = sp.get('platform');
    const q = sp.get('q');
    const quad = sp.get('quadrant');
    const tier = sp.get('tier');
    const inc = sp.get('inc');
    const sel = sp.get('sel');
    const openProfile = sp.get('openProfile');
    const collector = sp.get('collector');
    if (lens) setActiveLensId(lens);
    if (dir) setDirectionFilter(dir);
    if (st) setStatusFilter(st);
    if (plat) setPlatformFilter(plat);
    if (q) setSearchQuery(q);
    if (quad) setQuadrantFilter(quad);
    if (tier) setTierFilter(tier);
    if (inc === '0') setIncludeFiltered(false);
    if (sel) {
      preferredSelRef.current = sel;
      setSelectedId(sel);
    }
    if (openProfile === '1') setShowProfileDrawer(true);
    if (collector === '1') setShowCollector(true);
    urlHydratedRef.current = true;
  }, []);

  // Build return query string & keep URL synchronized
  const currentQueryString = useMemo(() => {
    const sp = new URLSearchParams();
    if (activeLensId) sp.set('lens', activeLensId);
    if (directionFilter !== 'all') sp.set('dir', directionFilter);
    if (statusFilter !== 'all') sp.set('status', statusFilter);
    if (platformFilter !== 'all') sp.set('platform', platformFilter);
    if (searchQuery.trim()) sp.set('q', searchQuery.trim());
    if (quadrantFilter !== 'all') sp.set('quadrant', quadrantFilter);
    if (tierFilter !== 'all') sp.set('tier', tierFilter);
    if (!includeFiltered) sp.set('inc', '0');
    if (selectedId) sp.set('sel', selectedId);
    return sp.toString();
  }, [
    activeLensId,
    directionFilter,
    statusFilter,
    platformFilter,
    searchQuery,
    quadrantFilter,
    tierFilter,
    includeFiltered,
    selectedId,
  ]);

  useEffect(() => {
    if (!urlHydratedRef.current || typeof window === 'undefined') return;
    const nextUrl = `${window.location.pathname}${currentQueryString ? `?${currentQueryString}` : ''}`;
    window.history.replaceState(null, '', nextUrl);
  }, [currentQueryString]);

  const currentReturnTo = useMemo(
    () => `/career/discover${currentQueryString ? `?${currentQueryString}` : ''}`,
    [currentQueryString],
  );

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (platformFilter !== 'all') params.set('platform', platformFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (searchQuery.trim()) params.set('search', searchQuery.trim());
      if (!includeFiltered) params.set('includeFiltered', '0');
      if (activeLensId) params.set('lensId', activeLensId);
      if (directionFilter !== 'all') params.set('directionKey', directionFilter);
      if (quadrantFilter !== 'all') params.set('quadrant', quadrantFilter);
      if (tierFilter !== 'all') params.set('tier', tierFilter);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const [res, queueRes] = await Promise.all([
        request<DiscoveryListResponse>(`/api/career/discovery${qs}`),
        request<DeliveryQueueResponse>('/api/career/delivery').catch(() => null),
      ]);
      setData(res);
      if (!activeLensId && res.activeLensId) {
        setActiveLensId(res.activeLensId);
      }
      if (queueRes) setQueueData(queueRes);
      setError(null);
      setSelectedId((prev) => {
        const preferred = preferredSelRef.current;
        if (preferred && res.items.some((i) => i.id === preferred)) {
          preferredSelRef.current = null;
          return preferred;
        }
        preferredSelRef.current = null;
        if (prev && res.items.some((i) => i.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const validIds = new Set(res.items.map((i) => i.id));
        const next = new Set(Array.from(prev).filter((id) => validIds.has(id)));
        return next.size === prev.size ? prev : next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载岗位发现池失败');
    }
  }, [platformFilter, statusFilter, searchQuery, includeFiltered, activeLensId, directionFilter, quadrantFilter, tierFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  // Seed collector city from CareerProfile preferredCities instead of hardcoding a city
  useEffect(() => {
    const firstCity = data?.careerProfile?.stored.preferredCities[0];
    if (firstCity && !liveCity) {
      setLiveCity(firstCity);
    }
  }, [data?.careerProfile?.stored.preferredCities, liveCity]);

  const selectedJob = useMemo<DiscoveredJobView | null>(
    () => data?.items.find((i) => i.id === selectedId) ?? null,
    [data?.items, selectedId],
  );

  useEffect(() => {
    setGreetingText(selectedJob?.greetingDraft ?? '');
    setGreetingHint(null);
    setEditingJd(false);
    setJdDraft(selectedJob?.jd ?? '');
    setExpandedEvidenceKey(null);
    setExpandedEvidenceFacts([]);
  }, [selectedJob?.id, selectedJob?.greetingDraft, selectedJob?.jd]);

  const enabledPlatforms = useMemo(
    () => (data?.settings.platforms ?? []).filter((p) => p.enabled),
    [data?.settings.platforms],
  );

  const refreshLiveSessions = useCallback(async (platforms: DiscoveryPlatformConfig[]) => {
    const api = typeof window !== 'undefined' ? window.jade?.discovery : undefined;
    if (!api || platforms.length === 0) return;
    try {
      const list = await api.getSessionStatus(platforms.map((p) => p.id));
      setLiveSessions(list);
    } catch {
      // ignore session check errors
    }
  }, []);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.jade?.discovery : undefined;
    setHasDesktopDiscovery(Boolean(api));
    if (!api) return;
    const unsubscribe = api.onProgress((ev) => {
      setLiveProgress(ev);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!hasDesktopDiscovery) return;
    const targets = enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? [];
    if (targets.length > 0) {
      void refreshLiveSessions(targets);
    }
  }, [hasDesktopDiscovery, enabledPlatforms, data?.settings.platforms, refreshLiveSessions]);

  async function openDiscoveryBrowser() {
    const api = window.jade?.discovery;
    if (!api) return;
    setLiveAlert(null);
    setError(null);
    const cfg = (data?.settings.platforms ?? []).find((p) => p.id === livePlatform);
    await api.openLoginWindow({ platform: livePlatform, url: cfg?.baseUrl });
    await refreshLiveSessions(enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? []);
  }

  async function clearDiscoverySession() {
    const api = window.jade?.discovery;
    if (!api) return;
    await api.clearSession(livePlatform);
    setNotice('已清除该平台的内置登录态');
    await refreshLiveSessions(enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? []);
  }

  async function runLiveSearch() {
    const api = window.jade?.discovery;
    if (!api) return;
    const keyword = liveKeyword.trim();
    const cfg = (data?.settings.platforms ?? []).find((p) => p.id === livePlatform);
    if (!keyword && (livePlatform === 'boss' || livePlatform === 'liepin')) {
      setError('请先输入搜索岗位关键词（例如：AI 产品经理）');
      return;
    }
    setBusyKey('live-scan');
    setShowCollector(true);
    setError(null);
    setNotice(null);
    setLiveAlert(null);
    setLiveProgress({
      phase: 'opening',
      message: '正在启动内置隔离浏览窗…',
      collected: 0,
      enriched: 0,
    });
    try {
      const res = await api.runSearch({
        platform: livePlatform,
        keyword,
        city: liveCity.trim() || undefined,
        maxCount: liveMaxCount,
        enrichDetails: liveEnrichDetails,
        customBaseUrl: cfg?.baseUrl,
      });
      await handleLiveResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '实时采集失败');
    } finally {
      setBusyKey(null);
      await refreshLiveSessions(enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? []);
    }
  }

  async function captureLivePage() {
    const api = window.jade?.discovery;
    if (!api) return;
    const cfg = (data?.settings.platforms ?? []).find((p) => p.id === livePlatform);
    setBusyKey('live-scan');
    setError(null);
    setNotice(null);
    setLiveAlert(null);
    try {
      const res = await api.captureCurrentPage({
        platform: livePlatform,
        enrichDetails: liveEnrichDetails,
        customBaseUrl: cfg?.baseUrl,
      });
      await handleLiveResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '抓取当前页面失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleLiveResult(res: {
    status: string;
    platform: string;
    jobs: unknown[];
    enrichedCount: number;
    message: string;
    warnings: string[];
  }) {
    if (res.status === 'login_required' || res.status === 'challenge') {
      setLiveAlert(res.message);
    }
    if (res.jobs.length > 0) {
      const imported = await post<{
        imported: number;
        updated: number;
        filteredCount: number;
        items: DiscoveredJobView[];
      }>('/api/career/discovery/import', {
        format: 'json',
        platform: res.platform,
        json: res.jobs,
      });
      const warnSuffix = res.warnings.length > 0 ? `；注意：${res.warnings.join(' ')}` : '';
      setNotice(
        `${res.message}；已入库新增 ${imported.imported} 条、更新 ${imported.updated} 条${imported.filteredCount > 0 ? `（规则拦截 ${imported.filteredCount} 条）` : ''}${warnSuffix}`,
      );
      await load();
      if (imported.items[0]?.id) setSelectedId(imported.items[0].id);
    } else if (res.status === 'ok') {
      setNotice(res.message);
    } else if (res.status === 'aborted') {
      setNotice(res.message);
    } else if (res.status === 'error') {
      setError(res.message);
    }
  }

  async function submitImport() {
    setBusyKey('import');
    setError(null);
    setNotice(null);
    try {
      let res: { imported: number; updated: number; filteredCount: number; blacklistedAdded: number; items: DiscoveredJobView[] };
      if (importTab === 'file' || importTab === 'getjobs_db') {
        if (!importFile) {
          setError('请先选择要导入的文件');
          setBusyKey(null);
          return;
        }
        const form = new FormData();
        form.append('file', importFile);
        form.append('platform', importPlatform);
        if (importTab === 'getjobs_db') form.append('format', 'getjobs_db');
        res = await request('/api/career/discovery/import', { method: 'POST', body: form });
      } else if (importTab === 'single') {
        res = await post('/api/career/discovery/import', {
          format: 'single',
          platform: importPlatform,
          job: singleJob,
        });
      } else {
        const trimmed = importText.trim();
        const isJson = trimmed.startsWith('{') || trimmed.startsWith('[');
        res = await post('/api/career/discovery/import', {
          format: isJson ? 'json' : 'text',
          platform: importPlatform,
          ...(isJson ? { json: JSON.parse(trimmed) } : { text: trimmed }),
        });
      }
      setNotice(
        `导入完成：新增 ${res.imported} 条，更新 ${res.updated} 条${res.filteredCount > 0 ? `（规则拦截 ${res.filteredCount} 条）` : ''}${res.blacklistedAdded > 0 ? `，同步黑名单 ${res.blacklistedAdded} 家` : ''}`,
      );
      setShowImport(false);
      setImportText('');
      setImportFile(null);
      setSingleJob({ company: '', title: '', salary: '', city: '', hrActive: '', url: '', jd: '' });
      await load();
      if (res.items[0]?.id) setSelectedId(res.items[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function setJobStatus(id: string, status: DiscoveryJobStatus, undoFrom?: { prev: DiscoveryJobStatus; label: string }) {
    setBusyKey(`status:${id}`);
    setError(null);
    try {
      await patch(`/api/career/discovery/${id}`, { status });
      await load();
      if (status === 'ignored' && undoFrom) {
        toast(`已忽略「${undoFrom.label}」`, {
          action: {
            label: '撤销',
            onClick: () => {
              void setJobStatus(id, undoFrom.prev);
            },
          },
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function batchSetStatus(ids: string[], status: DiscoveryJobStatus) {
    if (ids.length === 0) return;
    setBusyKey(`batch:${status}`);
    setError(null);
    try {
      const res = await patch<{ updated: number }>('/api/career/discovery', { ids, status });
      setSelectedIds(new Set());
      const label = status === 'shortlisted' ? '收藏' : status === 'ignored' ? '忽略' : '恢复待筛';
      setNotice(`已批量${label} ${res.updated} 个岗位`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量更新状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function removeJob(job: DiscoveredJobView) {
    if (!window.confirm(`确定永久删除「${job.company} · ${job.title}」吗？此操作无法撤销。`)) {
      return;
    }
    setBusyKey(`delete:${job.id}`);
    setError(null);
    try {
      await del(`/api/career/discovery/${job.id}`);
      setNotice('已删除该条发现记录');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function addMissingSkillToGrowth(skillName: string, job: DiscoveredJobView) {
    setError(null);
    try {
      await post('/api/career/growth', {
        skillName,
        sourceType: 'jd_gap',
        targetJobIds: job.linkedJobId ? [job.linkedJobId] : [],
      });
      setNotice(`已将「${skillName}」加入「技能成长」学习清单`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入学习清单失败');
    }
  }

  async function promoteJob(id: string) {
    setBusyKey(`promote:${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await post<{ jobId: string; draftId: string | null; draftNote?: string }>(
        `/api/career/discovery/${id}/promote`,
        { createDraft: true },
      );
      setNotice(
        res.draftId
          ? '已转入目标岗位并生成第一版简历草稿，可直接点击「打开岗位工作台」精修。'
          : res.draftNote || '已转入目标岗位库，可前往「岗位版本」生成草稿。',
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '转入岗位失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveJdDraft(id: string) {
    setBusyKey(`jd:${id}`);
    setError(null);
    try {
      await patch(`/api/career/discovery/${id}`, { jd: jdDraft });
      setEditingJd(false);
      setNotice('已保存岗位 JD，并重新核验母简历硬凭证与匹配分');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存岗位 JD 失败');
    } finally {
      setBusyKey(null);
    }
  }

  function jumpToJdEditor() {
    setEditingJd(true);
    setTimeout(() => {
      jdEditorSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      jdTextareaRef.current?.focus();
    }, 50);
  }

  async function generateGreeting(id: string) {
    setBusyKey(`greeting:${id}`);
    setError(null);
    try {
      const res = await post<{ greeting: string; mode: 'model' | 'local'; platformHint: string | null }>(
        `/api/career/discovery/${id}/greeting`,
        {},
        hasModel() ? modelHeaders() : undefined,
      );
      setGreetingText(res.greeting);
      setGreetingHint(res.platformHint);
      setNotice(res.mode === 'model' ? '已生成去 AI 味定制招呼语' : '已按本地已核实经历生成招呼语');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成招呼语失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function runSemanticReview(job: DiscoveredJobView) {
    setBusyKey(`review:${job.id}`);
    setError(null);
    try {
      const res = await post<{ mode: 'model' | 'local' }>(
        `/api/career/discovery/${job.id}/review`,
        { lensId: activeLensId || undefined },
        hasModel() ? modelHeaders() : undefined,
      );
      setNotice(
        res.mode === 'model'
          ? `已完成「${job.title}」的 AI 深度语义匹配点评`
          : `已按本地多维度规则完成「${job.title}」深度评估（配置 AI 模型后可获得模型级语义点评）`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 语义点评失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function openJobInBuiltInBrowser(job: DiscoveredJobView) {
    const api = window.jade?.discovery;
    if (!api || !job.url) return;
    await api.openLoginWindow({ platform: job.platform, url: job.url });
  }

  async function saveGreetingDraft(id: string) {
    setBusyKey(`save-greeting:${id}`);
    try {
      await patch(`/api/career/discovery/${id}`, { greetingDraft: greetingText });
      setNotice('招呼语草稿已保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存招呼语失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function copyGreeting() {
    if (!greetingText.trim()) return;
    try {
      await navigator.clipboard.writeText(greetingText);
      setNotice('已复制招呼语到剪贴板');
    } catch {
      setError('剪贴板写入失败，请手动全选复制');
    }
  }

  async function markApplied(
    job: DiscoveredJobView,
    stage: 'greeted' | 'platform_resume' | 'attachment_sent',
  ) {
    if (stage === 'attachment_sent' && !job.latestFinalId) {
      setError('该岗位尚未生成并定稿简历，请先点击「转入改简历」完成定稿后再确认已发附件。');
      return;
    }
    setBusyKey(`apply:${stage}:${job.id}`);
    setError(null);
    setNotice(null);
    try {
      await post(`/api/career/discovery/${job.id}/apply`, {
        stage,
        finalId: stage === 'attachment_sent' ? job.latestFinalId : null,
        confirmAttachmentSent: stage === 'attachment_sent',
        notes: `来源：${job.platformName}${job.url ? ` · ${job.url}` : ''}`,
      });
      const label =
        stage === 'greeted'
          ? '已打招呼（未记为已发简历）'
          : stage === 'attachment_sent'
            ? '已确认发送定稿附件'
            : '已发平台简历';
      setNotice(`已记录「${job.company} · ${job.title}」：${label}，已同步至「投递台账」`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '标记投递失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function rescoreAll() {
    setBusyKey('rescore');
    setError(null);
    setNotice(null);
    try {
      const res = await post<{ updated: number; masterRevision: number }>('/api/career/discovery/rescore', {});
      setNotice(`已按母简历第 v${res.masterRevision} 版重新计算 ${res.updated} 个岗位的匹配分与证据（已保留收藏与投递记录）。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '重算匹配分失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function updateRequirementKind(job: DiscoveredJobView, reqId: string, nextKind: Requirement['kind']) {
    setBusyKey(`req:${reqId}`);
    setError(null);
    try {
      const nextReqs = job.requirements.map((r) =>
        r.id === reqId ? { ...r, kind: nextKind, manualKind: true } : r,
      );
      await patch(`/api/career/discovery/${job.id}`, { requirements: nextReqs });
      setNotice(`已将「${job.company}」该条要求调整为「${nextKind}」并重算匹配度。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新要求分类失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function blacklistCompany(company: string) {
    const affected = (data?.items ?? []).filter((i) => i.company === company).length;
    if (
      !window.confirm(
        `确定将「${company}」加入公司黑名单吗？将自动拦截发现池中该公司的 ${affected || 1} 个岗位。`,
      )
    ) {
      return;
    }
    setBusyKey(`blacklist:${company}`);
    setError(null);
    try {
      await post('/api/career/discovery/blacklist', { company });
      setNotice(`已将「${company}」加入公司黑名单，系统已自动重算拦截状态`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入黑名单失败');
    } finally {
      setBusyKey(null);
    }
  }

  function openSettingsModal() {
    if (data?.settings) {
      setDraftSettings(structuredClone(data.settings));
    }
    setShowSettings(true);
  }

  async function saveSettings() {
    if (!draftSettings) return;
    setBusyKey('save-settings');
    setError(null);
    try {
      await put('/api/career/discovery/settings', draftSettings);
      setNotice('来源配置与过滤规则已保存并重算拦截状态');
      setShowSettings(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setBusyKey(null);
    }
  }

  function addCustomPlatform() {
    if (!draftSettings) return;
    const rawId = (newCustomPlatform.id || newCustomPlatform.name)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-');
    const name = newCustomPlatform.name.trim();
    if (!rawId || !name) {
      setError('请填写自定义平台名称和英文标识');
      return;
    }
    if (draftSettings.platforms.some((p) => p.id === rawId)) {
      setError(`平台标识「${rawId}」已存在`);
      return;
    }
    const nextPlatform: DiscoveryPlatformConfig = {
      id: rawId,
      name,
      builtin: false,
      enabled: true,
      priority: draftSettings.platforms.length + 1,
      dailyLimit: Math.max(0, Number(newCustomPlatform.dailyLimit) || 60),
      greetingPolicy: 'manual_only',
      repeatChat: false,
      baseUrl: newCustomPlatform.baseUrl.trim(),
    };
    setDraftSettings({
      ...draftSettings,
      platforms: [...draftSettings.platforms, nextPlatform],
    });
    setNewCustomPlatform({ id: '', name: '', baseUrl: '', dailyLimit: 60 });
  }

  async function enqueueJobs(ids: string[]) {
    if (ids.length === 0) {
      setError('没有可加入队列的候选岗位（可勾选或收藏几个未拦截岗位）');
      return;
    }
    setBusyKey('enqueue');
    setError(null);
    try {
      const res = await post<{
        enqueued: number;
        updated: number;
        skippedDuplicates: number;
        skippedFiltered: number;
      }>('/api/career/delivery', { discoveredJobIds: ids, mode: 'dry_run' });
      setShowQueue(true);
      setSelectedIds(new Set());
      setNotice(
        `已加入投递队列（默认演练模式）：新增 ${res.enqueued} 条，更新 ${res.updated} 条${res.skippedDuplicates > 0 ? `，防重跳过 ${res.skippedDuplicates} 条` : ''}${res.skippedFiltered > 0 ? `，拦截跳过 ${res.skippedFiltered} 条` : ''}`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入投递队列失败');
    } finally {
      setBusyKey(null);
    }
  }

  function clearAllFilters() {
    setPlatformFilter('all');
    setStatusFilter('all');
    setSearchQuery('');
    setIncludeFiltered(true);
    setDirectionFilter('all');
    setQuadrantFilter('all');
    setTierFilter('all');
  }

  const profileStored = data?.careerProfile?.stored;
  const activeDirections = data?.careerProfile?.snapshot.activeDirections ?? [];
  const dirSummary = data?.visualSummary?.byDirection ?? [];
  const activeLens = (data?.lenses ?? []).find((l) => l.id === (activeLensId || data?.activeLensId)) ?? data?.lenses?.[0];
  const hasAnyFilter =
    platformFilter !== 'all' ||
    statusFilter !== 'all' ||
    searchQuery.trim() !== '' ||
    !includeFiltered ||
    directionFilter !== 'all' ||
    quadrantFilter !== 'all' ||
    tierFilter !== 'all';

  const visibleItems = data?.items ?? [];
  const allSelected = visibleItems.length > 0 && visibleItems.every((i) => selectedIds.has(i.id));

  const recommendedKeywords = useMemo(() => {
    const chosen =
      directionFilter !== 'all'
        ? activeDirections.find((d) => d.key === directionFilter)
        : activeDirections.find((d) => d.key === profileStored?.primaryDirectionKey) ?? activeDirections[0];
    if (!chosen) return [];
    return Array.from(new Set([chosen.name, ...chosen.keywords])).slice(0, 6);
  }, [activeDirections, directionFilter, profileStored?.primaryDirectionKey]);

  return (
    <div className="space-y-3.5">
      {/* Row 1: Compact Career Profile & Direction & Lens Context Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-4 py-2.5 text-card-foreground shadow-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">岗位发现</h1>
          <span className="text-border">|</span>
          {profileStored?.headline ? (
            <span className="truncate text-xs text-foreground max-w-md" title={profileStored.headline}>
              <span className="text-muted-foreground">定位：</span>
              <strong>{profileStored.headline}</strong>
              {profileStored.preferredCities.length > 0 ? ` · ${profileStored.preferredCities.join('/')}` : ''}
              {profileStored.targetSalaryMinK > 0
                ? ` · ${profileStored.targetSalaryMinK}${profileStored.targetSalaryMaxK > profileStored.targetSalaryMinK ? `-${profileStored.targetSalaryMaxK}` : '+'}K`
                : ''}
            </span>
          ) : (
            <span className="text-xs text-amber-700 dark:text-amber-300">
              尚未完善职业画像，配置后可按期望城市/薪资与方向精准排序
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowProfileDrawer(true)}
            className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-800 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
          >
            编辑画像
          </button>
        </div>

        {/* Direction Pills + Lens Switcher */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDirectionFilter('all')}
            className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
              directionFilter === 'all'
                ? 'border-brand bg-brand font-medium text-brand-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            全部 ({data?.stats.total ?? 0})
          </button>
          {dirSummary.slice(0, 5).map((dir) => {
            const active = directionFilter === dir.directionKey;
            return (
              <button
                key={dir.directionKey}
                type="button"
                onClick={() => setDirectionFilter(active ? 'all' : dir.directionKey)}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                  active
                    ? 'border-brand bg-brand font-medium text-brand-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                {dir.directionName} ({dir.count})
              </button>
            );
          })}

          {(data?.lenses?.length ?? 0) > 0 && (
            <select
              aria-label="评分视角"
              value={activeLens?.id ?? ''}
              onChange={(e) => setActiveLensId(e.target.value)}
              className="ml-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground"
              title={activeLens?.description}
            >
              {(data?.lenses ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  视角：{l.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Row 2: Compact Action & Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-card-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowCollector((v) => !v)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              showCollector
                ? 'border-brand bg-brand-muted text-foreground'
                : 'border-border bg-background text-foreground hover:bg-accent'
            }`}
          >
            {showCollector ? '收起实时采集 ▴' : '实时采集 ▾'}
          </button>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
          >
            + 导入岗位
          </button>
          <button
            type="button"
            onClick={() => setShowAnalytics((v) => !v)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              showAnalytics
                ? 'border-brand bg-brand-muted text-foreground'
                : 'border-border bg-background text-foreground hover:bg-accent'
            }`}
          >
            {showAnalytics ? '收起分析看板 ▴' : '分析看板 ▾'}
          </button>
          <button
            type="button"
            onClick={() => setShowQueue((v) => !v)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              showQueue
                ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200'
                : 'border-border bg-background text-foreground hover:bg-accent'
            }`}
          >
            投递队列 ({queueData?.summary.total ?? 0})
          </button>
          <button
            type="button"
            onClick={openSettingsModal}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            平台与拦截规则
          </button>
          <button
            type="button"
            disabled={busyKey === 'rescore'}
            onClick={() => void rescoreAll()}
            className={`rounded-lg border px-2.5 py-1.5 text-xs transition disabled:opacity-50 ${
              (data?.staleCount ?? 0) > 0
                ? 'border-amber-300 bg-amber-50 font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            {busyKey === 'rescore'
              ? '重算中…'
              : (data?.staleCount ?? 0) > 0
                ? `重算 (${data?.staleCount}旧)`
                : '重算匹配分'}
          </button>
        </div>

        <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[260px]">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索公司、岗位、城市或 JD…"
            className="min-w-[160px] flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            <option value="all">全部状态 ({data?.stats.total ?? 0})</option>
            <option value="new">待筛选</option>
            <option value="shortlisted">已收藏 ({data?.stats.shortlisted ?? 0})</option>
            <option value="imported">已转入改简历</option>
            <option value="greeted">已打招呼</option>
            <option value="applied">已投递 ({data?.stats.applied ?? 0})</option>
            <option value="ignored">已忽略</option>
          </select>
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            <option value="all">全部平台</option>
            {(data?.settings.platforms ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={includeFiltered}
              onChange={(e) => setIncludeFiltered(e.target.checked)}
            />
            <span>含拦截 ({data?.stats.filtered ?? 0})</span>
          </label>
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`rounded px-2 py-0.5 ${viewMode === 'list' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'}`}
            >
              列表
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              className={`rounded px-2 py-0.5 ${viewMode === 'cards' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'}`}
            >
              4维
            </button>
          </div>
        </div>
      </div>

      {/* Notices & Alerts */}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {data && data.masterRevision === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200">
          <span>尚未导入母简历，当前仅按方向与条件偏好评分；导入母简历后即可解锁「母简历硬凭证」匹配分。</span>
          <Link href="/career/master" className="font-medium underline">
            去导入母简历 →
          </Link>
        </div>
      )}
      {(data?.staleCount ?? 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <span>
            母简历已更新至 v{data?.masterRevision}，当前有 {data?.staleCount} 个发现岗位的匹配分基于旧版母稿计算。
          </span>
          <button
            type="button"
            disabled={busyKey === 'rescore'}
            onClick={() => void rescoreAll()}
            className="rounded-lg bg-amber-900 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
          >
            {busyKey === 'rescore' ? '刷新中…' : '一键刷新全部匹配分'}
          </button>
        </div>
      )}
      {droppedAlert.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <span>
            画像已更新：{droppedAlert.length} 个已收藏岗位适配度明显下降（
            {droppedAlert.slice(0, 2).map((d) => `${d.company} ${d.before}→${d.after}`).join('，')}
            {droppedAlert.length > 2 ? ' 等' : ''}）。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setStatusFilter('shortlisted');
                if (droppedAlert[0]?.id) setSelectedId(droppedAlert[0].id);
              }}
              className="rounded bg-amber-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-800"
            >
              点此复核收藏
            </button>
            <button
              type="button"
              onClick={() => setDroppedAlert([])}
              className="text-xs underline"
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Delivery Queue */}
      {showQueue && (
        <DeliveryQueuePanel
          queue={queueData}
          hasDesktopDiscovery={hasDesktopDiscovery}
          onRefreshAll={load}
          onNotice={(msg) => setNotice(msg)}
          onError={(msg) => setError(msg)}
        />
      )}

      {/* Collapsible Live Browser Collector */}
      {showCollector && (
        hasDesktopDiscovery ? (
          <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-foreground">
                  在线实时搜岗（内置隔离浏览窗 · 不占用日常浏览器）
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  首次使用请先点击「打开登录 / 浏览窗」完成扫码登录；遇到滑块/验证码会自动停下交给你在浏览窗内处理。
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? []).slice(0, 4).map((p) => {
                  const s = liveSessions.find((item) => item.platform === p.id);
                  return (
                    <span
                      key={p.id}
                      className={`rounded-full border px-2 py-0.5 text-[11px] ${
                        s?.loggedIn
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'border-border bg-muted/50 text-muted-foreground'
                      }`}
                    >
                      {p.name}：{s?.loggedIn ? '已登录' : '未登录'}
                    </span>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={livePlatform}
                onChange={(e) => setLivePlatform(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
              >
                {(enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <input
                type="text"
                list="career-discovery-cities"
                value={liveCity}
                onChange={(e) => setLiveCity(e.target.value)}
                placeholder="城市（如 全国 / 期望城市）"
                className="w-32 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
              />
              <datalist id="career-discovery-cities">
                {['全国', '深圳', '北京', '上海', '广州', '杭州', '成都', '南京', '武汉', '西安', '苏州'].map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>

              <input
                type="text"
                value={liveKeyword}
                onChange={(e) => setLiveKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && busyKey !== 'live-scan') void runLiveSearch();
                }}
                placeholder="输入搜索岗位关键词（例如：AI 产品经理、具身智能）"
                className="min-w-[220px] flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
              />

              <select
                value={liveMaxCount}
                onChange={(e) => setLiveMaxCount(Number(e.target.value))}
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
              >
                <option value={10}>采 10 条</option>
                <option value={15}>采 15 条</option>
                <option value={25}>采 25 条</option>
                <option value={40}>采 40 条</option>
              </select>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={liveEnrichDetails}
                  onChange={(e) => setLiveEnrichDetails(e.target.checked)}
                />
                补齐完整 JD 详情
              </label>
            </div>

            {recommendedKeywords.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-muted-foreground">按当前方向推荐搜岗词：</span>
                {recommendedKeywords.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => setLiveKeyword(kw)}
                    className="rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-foreground hover:bg-accent"
                  >
                    + {kw}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void openDiscoveryBrowser()}
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
              >
                打开登录 / 浏览窗
              </button>
              <button
                type="button"
                disabled={busyKey === 'live-scan'}
                onClick={() => void runLiveSearch()}
                className="rounded-lg bg-brand px-4 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'live-scan' ? '正在采集中…' : '开始实时采集'}
              </button>
              <button
                type="button"
                disabled={busyKey === 'live-scan'}
                onClick={() => void captureLivePage()}
                className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
              >
                抓取当前浏览页
              </button>
              {busyKey === 'live-scan' && (
                <button
                  type="button"
                  onClick={() => void window.jade?.discovery?.abortSearch()}
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300"
                >
                  停止采集
                </button>
              )}
              <button
                type="button"
                onClick={() => void clearDiscoverySession()}
                className="ml-auto text-xs text-muted-foreground hover:text-foreground"
              >
                清除该平台登录态
              </button>
            </div>

            {liveProgress && (
              <div className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-foreground">
                {liveProgress.message}
                {liveProgress.total ? `（已补齐 ${liveProgress.enriched}/${liveProgress.total}）` : ''}
              </div>
            )}

            {liveAlert && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                {liveAlert}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
            提示：内置隔离浏览器实时搜岗功能在桌面客户端中可用；当前环境仍支持通过「+ 导入岗位」粘贴文本、JSON / CSV 及第三方岗位库导入。
          </div>
        )
      )}

      {/* Collapsible Visual Workbench Board */}
      {showAnalytics && (
        <DiscoveryVisualBoard
          lenses={data?.lenses ?? []}
          activeLensId={activeLensId || data?.activeLensId}
          onSelectLens={(id) => setActiveLensId(id)}
          summary={data?.visualSummary ?? null}
          selectedDirection={directionFilter}
          onSelectDirection={setDirectionFilter}
          selectedQuadrant={quadrantFilter}
          onSelectQuadrant={setQuadrantFilter}
          selectedTier={tierFilter}
          onSelectTier={setTierFilter}
          selectedJobId={selectedId}
          onSelectJob={(id) => setSelectedId(id)}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          onClose={() => setShowAnalytics(false)}
          onSearchByDirection={(directionName) => {
            setLiveKeyword(directionName);
            setShowCollector(true);
            if (data?.careerProfile?.stored.preferredCities[0]) {
              setLiveCity(data.careerProfile.stored.preferredCities[0]);
            }
            setNotice(
              hasDesktopDiscovery
                ? `已将「${directionName}」填入实时采集搜索框，可直接点击「开始实时采集」。`
                : `当前为浏览器预览模式，可按「${directionName}」筛选或导入对应岗位。`,
            );
          }}
        />
      )}

      {/* Active Visualization Drill Filter Reminder when analytics board is collapsed */}
      {!showAnalytics && (quadrantFilter !== 'all' || tierFilter !== 'all') && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200">
          <span>当前已启用看板下钻筛选：</span>
          {tierFilter !== 'all' && <span className="rounded bg-background px-2 py-0.5 text-foreground">层级: {tierFilter}</span>}
          {quadrantFilter !== 'all' && <span className="rounded bg-background px-2 py-0.5 text-foreground">象限: {quadrantFilter}</span>}
          <button
            type="button"
            onClick={() => {
              setQuadrantFilter('all');
              setTierFilter('all');
            }}
            className="ml-auto font-medium underline"
          >
            清除下钻
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      {visibleItems.length === 0 ? (
        hasAnyFilter && (data?.stats.total ?? 0) > 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-card p-10 text-center text-card-foreground">
            <div className="text-base font-medium text-foreground">当前筛选条件下没有匹配的岗位</div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              发现池共有 {data?.stats.total} 个岗位。当前条件：
              {directionFilter !== 'all' ? ` 方向=${directionFilter}` : ''}
              {statusFilter !== 'all' ? ` 状态=${statusFilter}` : ''}
              {platformFilter !== 'all' ? ` 平台=${platformFilter}` : ''}
              {quadrantFilter !== 'all' ? ` 象限=${quadrantFilter}` : ''}
              {tierFilter !== 'all' ? ` 层级=${tierFilter}` : ''}
              {searchQuery.trim() ? ` 关键词="${searchQuery.trim()}"` : ''}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={clearAllFilters}
                className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
              >
                一键清空全部筛选
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-border bg-card p-12 text-center text-card-foreground">
            <div className="text-base font-medium text-foreground">发现池还没有岗位</div>
            <p className="mt-1.5 text-sm text-muted-foreground">
              你可以直接粘贴岗位文本、导入 JSON / CSV、兼容第三方岗位库（如 getjobs.db），或打开桌面端实时采集。
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => setShowImport(true)}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover"
              >
                立即导入岗位
              </button>
              {hasDesktopDiscovery && (
                <button
                  type="button"
                  onClick={() => setShowCollector(true)}
                  className="rounded-lg border border-border bg-background px-4 py-2 text-sm text-foreground hover:bg-accent"
                >
                  打开实时采集
                </button>
              )}
              <Link
                href="/career/growth"
                className="rounded-lg border border-border bg-background px-4 py-2 text-sm text-foreground hover:bg-accent"
              >
                前往技能成长
              </Link>
            </div>
          </div>
        )
      ) : (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left Job List + Batch Toolbar */}
          <div className="space-y-2 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-card-foreground">
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedIds(new Set(visibleItems.map((i) => i.id)));
                    } else {
                      setSelectedIds(new Set());
                    }
                  }}
                />
                <span>
                  {selectedIds.size > 0 ? `已选 ${selectedIds.size}/${visibleItems.length}` : `共 ${visibleItems.length} 岗`}
                </span>
              </label>

              {selectedIds.size > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={Boolean(busyKey?.startsWith('batch:'))}
                    onClick={() => void batchSetStatus(Array.from(selectedIds), 'shortlisted')}
                    className="rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
                  >
                    批量收藏
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyKey?.startsWith('batch:'))}
                    onClick={() => void batchSetStatus(Array.from(selectedIds), 'ignored')}
                    className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent"
                  >
                    批量忽略
                  </button>
                  <button
                    type="button"
                    disabled={busyKey === 'enqueue'}
                    onClick={() =>
                      void enqueueJobs(
                        visibleItems
                          .filter((i) => selectedIds.has(i.id) && i.filterReasons.length === 0)
                          .map((i) => i.id),
                      )
                    }
                    className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
                  >
                    入投递队列
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="text-[11px] text-muted-foreground underline"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busyKey === 'enqueue'}
                  onClick={() =>
                    void enqueueJobs(
                      visibleItems
                        .filter((i) => i.status === 'shortlisted' && i.filterReasons.length === 0)
                        .map((i) => i.id),
                    )
                  }
                  className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
                >
                  已收藏批量入队列
                </button>
              )}
            </div>

            <div className="space-y-2">
              {visibleItems.map((job) => {
                const active = job.id === selectedJob?.id;
                const st = DISCOVERY_STATUS_META[job.status];
                const resumePill = resumeVersionBadge(job);
                const checked = selectedIds.has(job.id);
                const composite = job.lensEvaluation?.compositeScore ?? job.matchScore;
                const isFiltered = job.filterReasons.length > 0;
                return (
                  <div
                    key={job.id}
                    onClick={() => setSelectedId(job.id)}
                    className={`cursor-pointer rounded-xl border p-3.5 transition ${
                      active
                        ? 'border-brand bg-accent/50 shadow-sm ring-1 ring-brand/30'
                        : 'border-border bg-card hover:border-foreground/30'
                    }`}
                  >
                    {/* Row 1: Checkbox + Job Title + Salary + Single Primary Score */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(job.id);
                              else next.delete(job.id);
                              return next;
                            });
                          }}
                          className="mt-1 h-3.5 w-3.5 shrink-0 accent-brand"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <h2 className="truncate text-base font-semibold text-foreground">
                              {cleanDisplayTitle(job.title, job.salary)}
                            </h2>
                            {cleanDisplaySalary(job.salary) ? (
                              <span className="shrink-0 text-sm font-semibold text-rose-600 dark:text-rose-400">
                                {cleanDisplaySalary(job.salary)}
                              </span>
                            ) : (
                              <span className="shrink-0 text-xs text-muted-foreground">薪资待补齐</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${
                            isFiltered
                              ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300'
                              : composite >= 75
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : composite >= 55
                                  ? 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-300'
                                  : 'border-border bg-muted text-muted-foreground'
                          }`}
                        >
                          {isFiltered ? '已拦截' : `综合 ${composite}`}
                        </span>
                      </div>
                    </div>

                    {/* Row 2: Muted Metadata */}
                    <div className="mt-1 truncate pl-5 text-xs text-muted-foreground">
                      {job.company}
                      {job.city ? ` · ${job.city}` : ''}
                      {` · ${job.platformName}`}
                      {job.hrActive ? ` · ${job.hrActive}` : ''}
                      {job.lensEvaluation?.bestDirectionName ? ` · ${job.lensEvaluation.bestDirectionName}` : ''}
                    </div>

                    {viewMode === 'cards' && job.lensEvaluation && (
                      <div className="mt-2 ml-5 grid grid-cols-4 gap-1.5 rounded-lg bg-muted/50 p-2">
                        {job.lensEvaluation.dimensions.map((d) => (
                          <div key={d.id} className="space-y-1">
                            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                              <span className="truncate">
                                {d.id === 'resume_evidence'
                                  ? '实证'
                                  : d.id === 'direction_fit'
                                    ? '方向'
                                    : d.id === 'material_potential'
                                      ? '潜力'
                                      : '偏好'}
                              </span>
                              <span className="font-mono font-medium text-foreground">{d.score}</span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={`h-full rounded-full ${
                                  d.isPotentialOnly ? 'bg-amber-500' : 'bg-brand'
                                }`}
                                style={{ width: `${d.score}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Row 3: 1-line Match Reason + Resume Version Pill + Quick Actions */}
                    <div className="mt-2 space-y-1.5 pl-5">
                      <div className="truncate text-[11px] text-muted-foreground" title={jobReasonSummary(job)}>
                        {jobReasonSummary(job)}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded-full border px-2 py-0.5 text-[11px] ${resumePill.cls}`}>
                            {resumePill.label}
                          </span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] ${st.badge}`}>
                            {st.label}
                          </span>
                          {!job.jd.trim() && job.requirements.length === 0 && (
                            <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
                              缺少 JD
                            </span>
                          )}
                          {job.lensEvaluation?.aiReview?.stale && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              点评待更新
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() =>
                              void setJobStatus(job.id, job.status === 'shortlisted' ? 'new' : 'shortlisted')
                            }
                            className="rounded border border-border bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent"
                          >
                            {job.status === 'shortlisted' ? '取消收藏' : '收藏'}
                          </button>
                          {job.status === 'ignored' ? (
                            <button
                              type="button"
                              onClick={() => void setJobStatus(job.id, 'new')}
                              className="rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs text-sky-800 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
                            >
                              恢复待筛
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void setJobStatus(job.id, 'ignored', {
                                  prev: job.status,
                                  label: `${job.company} · ${job.title}`,
                                })
                              }
                              className="rounded border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                            >
                              忽略
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Detail & Manual Apply Workbench */}
          <div className="lg:col-span-7">
            {selectedJob && (
              <div className="sticky top-4 space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-foreground px-2 py-0.5 text-xs font-medium text-background">
                        {selectedJob.platformName}
                      </span>
                      <h2 className="text-lg font-semibold text-foreground">
                        {cleanDisplayTitle(selectedJob.title, selectedJob.salary)}
                      </h2>
                      {cleanDisplaySalary(selectedJob.salary) ? (
                        <span className="text-base font-semibold text-rose-600 dark:text-rose-400">
                          {cleanDisplaySalary(selectedJob.salary)}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">薪资待补齐</span>
                      )}
                    </div>
                    <div className="mt-1 text-sm text-muted-foreground">
                      {selectedJob.company}
                      {selectedJob.city ? ` · ${selectedJob.city}` : ''}
                      {selectedJob.experience ? ` · ${selectedJob.experience}` : ''}
                      {selectedJob.education ? ` · ${selectedJob.education}` : ''}
                      {selectedJob.hrName ? ` · ${selectedJob.hrName}` : ''}
                      {selectedJob.hrActive ? `（${selectedJob.hrActive}）` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void blacklistCompany(selectedJob.company)}
                      className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
                    >
                      拉黑该公司
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeJob(selectedJob)}
                      className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      删除
                    </button>
                  </div>
                </div>

                {/* Multi-Dimension Evaluation & AI Semantic Review */}
                {selectedJob.lensEvaluation && (
                  <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/25">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-foreground">
                          4 维评分拆解（{selectedJob.lensEvaluation.lensName}）
                        </span>
                        <span className="rounded-full bg-brand px-2.5 py-0.5 text-[11px] font-semibold text-brand-foreground">
                          综合 {selectedJob.lensEvaluation.compositeScore} 分
                        </span>
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300">
                          母简历硬凭证 {selectedJob.lensEvaluation.resumeEvidenceScore} 分
                        </span>
                        <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-300">
                          方向：{selectedJob.lensEvaluation.bestDirectionName}
                        </span>
                        <span className={`rounded-full border px-2 py-0.5 text-[11px] ${FIT_LEVEL_META[selectedJob.fitLevel].badge}`}>
                          {FIT_LEVEL_META[selectedJob.fitLevel].label}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busyKey === `review:${selectedJob.id}`}
                        onClick={() => void runSemanticReview(selectedJob)}
                        className="rounded-lg border border-indigo-300 bg-background px-2.5 py-1 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800 dark:text-indigo-200 dark:hover:bg-indigo-950"
                      >
                        {busyKey === `review:${selectedJob.id}`
                          ? 'AI 点评中…'
                          : selectedJob.lensEvaluation.aiReview?.stale
                            ? '按当前画像重评'
                            : selectedJob.lensEvaluation.aiReview
                              ? '重新 AI 语义点评'
                              : '运行 AI 语义点评'}
                      </button>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      {selectedJob.lensEvaluation.dimensions.map((dim) => (
                        <div
                          key={dim.id}
                          className="space-y-1 rounded-lg border border-border bg-background p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-medium text-foreground">
                              {dim.label}
                              {dim.isPotentialOnly && (
                                <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                  仅潜力参考
                                </span>
                              )}
                            </span>
                            <span className="font-mono font-semibold text-foreground">
                              {dim.score}（权重 {dim.weight}）
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className={`h-full rounded-full ${
                                dim.isPotentialOnly ? 'bg-amber-500' : 'bg-brand'
                              }`}
                              style={{ width: `${dim.score}%` }}
                            />
                          </div>
                          <div className="text-[11px] text-muted-foreground">{dim.summary}</div>
                        </div>
                      ))}
                    </div>

                    {selectedJob.lensEvaluation.aiReview && (
                      <div className="space-y-1.5 rounded-lg border border-indigo-200 bg-background p-3 text-xs dark:border-indigo-900">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-indigo-900 dark:text-indigo-200">
                              AI 深度语义点评：{selectedJob.lensEvaluation.aiReview.verdictLabel}
                            </span>
                            {selectedJob.lensEvaluation.aiReview.stale && (
                              <span className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
                                基于旧画像（未计入当前总分）：
                                {selectedJob.lensEvaluation.aiReview.staleReasons?.join('、') || '条件已变更'}
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-muted-foreground">
                            {selectedJob.lensEvaluation.aiReview.stale
                              ? '旧微调已冻结'
                              : `评分微调 ${selectedJob.lensEvaluation.aiReview.scoreAdjustment >= 0 ? '+' : ''}${selectedJob.lensEvaluation.aiReview.scoreAdjustment}`}{' '}
                            · {selectedJob.lensEvaluation.aiReview.modelUsed}
                          </span>
                        </div>
                        <p className="leading-relaxed text-foreground">
                          {selectedJob.lensEvaluation.aiReview.rationale}
                        </p>
                        {selectedJob.lensEvaluation.aiReview.suggestedAngle && (
                          <div className="rounded bg-indigo-50/70 px-2.5 py-1.5 text-[11px] text-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200">
                            <strong>切入策略：</strong>
                            {selectedJob.lensEvaluation.aiReview.suggestedAngle}
                          </div>
                        )}
                      </div>
                    )}

                    {selectedJob.lensEvaluation.recommendedMaterials.length > 0 && (
                      <div className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs dark:border-amber-900 dark:bg-amber-950/35">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-amber-900 dark:text-amber-200">
                            可补缺口的公司/行业参考素材（严格隔离：点击可现场查原文/笔记，不冒充实绩）
                          </span>
                          <Link
                            href={
                              selectedJob.status === 'shortlisted'
                                ? `/career/materials?discoveredJobId=${encodeURIComponent(selectedJob.id)}`
                                : selectedJob.lensEvaluation.bestDirectionKey
                                  ? `/career/materials?dir=${encodeURIComponent(selectedJob.lensEvaluation.bestDirectionKey)}`
                                  : '/career/materials'
                            }
                            className="shrink-0 text-[11px] text-amber-800 underline hover:text-amber-950 dark:text-amber-300"
                          >
                            打开素材库 →
                          </Link>
                        </div>
                        <ul className="space-y-1 text-[11px] text-amber-950 dark:text-amber-100">
                          {selectedJob.lensEvaluation.recommendedMaterials.map((mat) => (
                            <li key={mat.id} className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setInspectMaterialId(mat.id)}
                                className="text-left hover:underline"
                              >
                                • <strong>{mat.title}</strong>（{mat.reason}）
                              </button>
                              <button
                                type="button"
                                onClick={() => setInspectMaterialId(mat.id)}
                                className="shrink-0 rounded border border-amber-300 bg-background px-2 py-0.5 text-[10px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:text-amber-200"
                              >
                                查看详情/原文
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Missing JD Notice */}
                {!selectedJob.jd.trim() && selectedJob.requirements.length === 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                    <span>
                      当前岗位尚未采集到完整 JD 正文，母简历硬凭证、核实亮点与技能缺口暂无法准确核验。
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={jumpToJdEditor}
                        className="rounded-lg border border-amber-300 bg-background px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:text-amber-200 dark:hover:bg-amber-950"
                      >
                        去粘贴补齐 JD
                      </button>
                      {selectedJob.url && (
                        <a
                          href={selectedJob.url}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                        >
                          查看原岗位 ↗
                        </a>
                      )}
                    </div>
                  </div>
                )}

                {/* Match & Skill Gap */}
                {selectedJob.unverifiedThresholds.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                    <span className="font-semibold">关键门槛待核实（当前非完全满足）：</span>
                    {selectedJob.unverifiedThresholds.join('、')}
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <div className="text-xs font-medium text-foreground">已完全核实亮点</div>
                    {selectedJob.highlights.length === 0 ? (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {!selectedJob.jd.trim() && selectedJob.requirements.length === 0
                          ? '当前尚未采集到 JD 正文，补齐后自动核验亮点'
                          : '暂无完全核实亮点（部分条件待核实请看下方明细）'}
                      </div>
                    ) : (
                      <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground">
                        {selectedJob.highlights.map((h) => (
                          <li key={h}>• {h}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <div className="text-xs font-medium text-foreground">待补齐技能缺口（点击送去学习）</div>
                    {selectedJob.missingSkills.length === 0 ? (
                      !selectedJob.jd.trim() && selectedJob.requirements.length === 0 ? (
                        <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                          当前尚未采集到 JD 正文，暂无法识别缺口（不代表无缺口）
                        </div>
                      ) : (
                        <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">
                          暂未检测到明显硬性技能缺口
                        </div>
                      )
                    ) : (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {selectedJob.missingSkills.map((skill) => (
                          <button
                            key={skill}
                            type="button"
                            onClick={() => void addMissingSkillToGrowth(skill, selectedJob)}
                            className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs text-amber-900 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200"
                          >
                            + 学 {skill}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {selectedJob.matchBreakdown.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3.5">
                    <div className="flex items-center justify-between text-xs font-medium text-foreground">
                      <span>逐条匹配证据与要求分类（点击「有证据」可展开母简历原文；可手动改分类）</span>
                      <span className="text-[11px] text-muted-foreground">
                        基于母稿 v{selectedJob.scoredMasterRevision || 0}
                      </span>
                    </div>
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {selectedJob.matchBreakdown.map((item) => (
                        <div key={item.requirementId} className="rounded-lg border border-border bg-background p-2.5 text-xs">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <span className="flex-1 text-foreground">{item.text}</span>
                            <div className="flex items-center gap-1">
                              {(['硬性要求', '职责', '加分项'] as Requirement['kind'][]).map((k) => (
                                <button
                                  key={k}
                                  type="button"
                                  disabled={busyKey === `req:${item.requirementId}`}
                                  onClick={() => void updateRequirementKind(selectedJob, item.requirementId, k)}
                                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                                    item.kind === k
                                      ? k === '硬性要求'
                                        ? 'bg-rose-600 text-white'
                                        : k === '职责'
                                          ? 'bg-foreground text-background'
                                          : 'bg-sky-600 text-white'
                                      : 'border border-border bg-background text-muted-foreground hover:bg-accent'
                                  }`}
                                >
                                  {k}
                                </button>
                              ))}
                            </div>
                          </div>
                          {item.signals.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {item.signals.map((sig, sIdx) => {
                                const sigKey = `${item.requirementId}:${sIdx}:${sig.label}`;
                                const clickable = sig.evidenceFacts.length > 0;
                                return (
                                  <button
                                    key={sigKey}
                                    type="button"
                                    disabled={!clickable}
                                    onClick={() => {
                                      if (!clickable) return;
                                      if (expandedEvidenceKey === sigKey) {
                                        setExpandedEvidenceKey(null);
                                        setExpandedEvidenceFacts([]);
                                      } else {
                                        setExpandedEvidenceKey(sigKey);
                                        setExpandedEvidenceFacts(sig.evidenceFacts);
                                      }
                                    }}
                                    className={`rounded-full border px-2 py-0.5 text-[11px] ${
                                      sig.status === 'evidenced'
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300'
                                        : sig.status === 'unverified'
                                          ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300'
                                          : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300'
                                    } ${clickable ? 'cursor-pointer underline-offset-2 hover:underline' : 'cursor-default'}`}
                                  >
                                    {sig.label}
                                    {clickable ? '（点开原文）' : ''}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                          {expandedEvidenceKey?.startsWith(`${item.requirementId}:`) && expandedEvidenceFacts.length > 0 && (
                            <div className="mt-2 space-y-1 rounded-md border border-emerald-200 bg-emerald-50/50 p-2 text-[11px] text-foreground dark:border-emerald-900 dark:bg-emerald-950/40">
                              <div className="font-medium text-emerald-900 dark:text-emerald-200">对应母简历原文依据：</div>
                              {expandedEvidenceFacts.map((ef) => (
                                <div key={ef.factId} className="leading-relaxed">
                                  <span className="font-medium">
                                    [{ef.section} · {ef.group}]
                                  </span>{' '}
                                  {ef.text}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Manual Apply & Resume Workbench */}
                <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-4 dark:border-sky-900 dark:bg-sky-950/25">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-foreground">简历版本与投递辅助区</div>
                    <div className="flex flex-wrap gap-2">
                      {selectedJob.url ? (
                        <>
                          {hasDesktopDiscovery && (
                            <button
                              type="button"
                              onClick={() => void openJobInBuiltInBrowser(selectedJob)}
                              className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
                            >
                              在内置浏览窗打开 ↗
                            </button>
                          )}
                          <a
                            href={selectedJob.url}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
                          >
                            1. 打开原岗位页 ↗
                          </a>
                        </>
                      ) : (
                        <span className="self-center text-xs text-muted-foreground">（暂无原链接）</span>
                      )}
                      <button
                        type="button"
                        disabled={busyKey === `promote:${selectedJob.id}`}
                        onClick={() => void promoteJob(selectedJob.id)}
                        className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
                      >
                        {selectedJob.linkedJobId ? '已转入目标岗位' : '2. 转入改简历'}
                      </button>
                      {selectedJob.latestDraftId && (
                        <Link
                          href={`/career/jobs/${selectedJob.latestDraftId}?from=discover&returnTo=${encodeURIComponent(currentReturnTo)}`}
                          className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
                        >
                          打开岗位工作台
                        </Link>
                      )}
                    </div>
                  </div>

                  {/* Resume File Quick Actions */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-muted-foreground">投递用简历：</span>
                    {selectedJob.latestFinalId ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void downloadFinal(selectedJob.latestFinalId!, 'pdf')}
                          className="rounded-lg border border-border bg-background px-2.5 py-1 text-foreground hover:bg-accent"
                        >
                          下载定稿 PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => void downloadFinal(selectedJob.latestFinalId!, 'docx')}
                          className="rounded-lg border border-border bg-background px-2.5 py-1 text-foreground hover:bg-accent"
                        >
                          下载 Word
                        </button>
                        <button
                          type="button"
                          onClick={() => void downloadFinal(selectedJob.latestFinalId!, 'png')}
                          className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                        >
                          下载图片简历（PNG）
                        </button>
                      </>
                    ) : (
                      <span className="text-muted-foreground">尚未定稿，可先点击「转入改简历」生成并定稿。</span>
                    )}
                    {typeof window !== 'undefined' && window.jade?.openExportsDir && (
                      <button
                        type="button"
                        onClick={() => void window.jade?.openExportsDir?.()}
                        className="rounded-lg border border-border bg-background px-2.5 py-1 text-foreground hover:bg-accent"
                      >
                        打开导出文件夹
                      </button>
                    )}
                  </div>

                  {/* De-AI Greeting */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">去 AI 味开场招呼语</span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyKey === `greeting:${selectedJob.id}`}
                          onClick={() => void generateGreeting(selectedJob.id)}
                          className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent disabled:opacity-50"
                        >
                          {busyKey === `greeting:${selectedJob.id}` ? '生成中…' : '生成招呼语'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveGreetingDraft(selectedJob.id)}
                          className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          保存草稿
                        </button>
                        <button
                          type="button"
                          disabled={!greetingText.trim()}
                          onClick={() => void copyGreeting()}
                          className="rounded-lg bg-brand px-3 py-1 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-40"
                        >
                          复制招呼语
                        </button>
                      </div>
                    </div>
                    {greetingHint && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300">
                        {greetingHint}
                      </div>
                    )}
                    <textarea
                      rows={3}
                      value={greetingText}
                      onChange={(e) => setGreetingText(e.target.value)}
                      placeholder="点击「生成招呼语」，将严格基于你的已核实母简历经历生成自然、不浮夸的开场沟通文案…"
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <Link
                      href="/career/growth"
                      className="text-xs text-sky-700 underline hover:text-sky-900 dark:text-sky-300"
                    >
                      去「技能成长」查看全部发现岗位的聚合学习缺口 →
                    </Link>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyKey === 'enqueue'}
                        onClick={() => void enqueueJobs([selectedJob.id])}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
                      >
                        加入投递队列
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyKey?.startsWith('apply:'))}
                        onClick={() => void markApplied(selectedJob, 'greeted')}
                        className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-1.5 text-xs font-medium text-cyan-800 hover:bg-cyan-100 disabled:opacity-50 dark:border-cyan-900 dark:bg-cyan-950/60 dark:text-cyan-200"
                      >
                        已打招呼
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyKey?.startsWith('apply:'))}
                        onClick={() => void markApplied(selectedJob, 'platform_resume')}
                        className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        已发平台简历
                      </button>
                      {selectedJob.latestFinalId && (
                        <button
                          type="button"
                          disabled={Boolean(busyKey?.startsWith('apply:'))}
                          onClick={() => void markApplied(selectedJob, 'attachment_sent')}
                          className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-200"
                        >
                          确认已发附件
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Cleaned JD */}
                <div ref={jdEditorSectionRef}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">岗位详情（已清洗页面噪音）</span>
                    {!editingJd ? (
                      <button
                        type="button"
                        onClick={() => {
                          setJdDraft(selectedJob.jd ?? '');
                          setEditingJd(true);
                        }}
                        className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                      >
                        {selectedJob.jd.trim() ? '编辑 JD' : '粘贴补齐 JD'}
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingJd(false);
                            setJdDraft(selectedJob.jd ?? '');
                          }}
                          className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === `jd:${selectedJob.id}`}
                          onClick={() => void saveJdDraft(selectedJob.id)}
                          className="rounded-lg bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
                        >
                          {busyKey === `jd:${selectedJob.id}` ? '保存中…' : '保存并重算匹配分'}
                        </button>
                      </div>
                    )}
                  </div>
                  {editingJd ? (
                    <textarea
                      ref={jdTextareaRef}
                      rows={8}
                      value={jdDraft}
                      onChange={(e) => setJdDraft(e.target.value)}
                      placeholder="粘贴或输入该岗位的职责与任职要求正文，保存后系统将自动拆解要求并重算母简历硬凭证分…"
                      className="w-full rounded-xl border border-border bg-background p-3 text-xs leading-relaxed text-foreground"
                    />
                  ) : (
                    <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-muted/40 p-3.5 text-xs leading-relaxed text-foreground">
                      {selectedJob.jd || '暂未录入详细岗位描述，可点击右上角「粘贴补齐 JD」补充后自动重算匹配分'}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-2xl space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-foreground">导入岗位信息</h3>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="text-sm text-muted-foreground hover:text-foreground"
              >
                关闭
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['text', '粘贴岗位文本'],
                  ['file', '导入 JSON / CSV 文件'],
                  ['getjobs_db', '导入第三方岗位库'],
                  ['single', '单条录入（含原链接）'],
                ] as Array<[ImportTab, string]>
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setImportTab(tab)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    importTab === tab
                      ? 'bg-brand text-brand-foreground'
                      : 'border border-border bg-background text-foreground hover:bg-accent'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {importTab !== 'getjobs_db' && (
              <div className="flex items-center gap-3">
                <label className="text-xs font-medium text-foreground">默认来源平台</label>
                <select
                  value={importPlatform}
                  onChange={(e) => setImportPlatform(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
                >
                  {(enabledPlatforms.length > 0 ? enabledPlatforms : data?.settings.platforms ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {importTab === 'text' && (
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">
                  支持直接粘贴 JSON 数组，或用 `---` 分隔多个岗位文本块（可包含「公司：」「岗位：」「薪资：」「链接：」等）。
                </p>
                <textarea
                  rows={8}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder={`公司：示例科技\n岗位：AI 产品经理\n薪资：25-35K\n城市：深圳\n链接：https://www.zhipin.com/job_detail/xxx.html\n任职要求：\n1. 熟悉 LangGraph 或工作流编排；`}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
            )}

            {(importTab === 'file' || importTab === 'getjobs_db') && (
              <div className="space-y-2 rounded-xl border border-dashed border-border bg-muted/40 p-5">
                <div className="text-xs text-muted-foreground">
                  {importTab === 'getjobs_db'
                    ? '选择兼容 SQLite 格式的第三方岗位数据库（如 getjobs.db），工作台将以只读方式提取岗位记录与公司黑名单。'
                    : '选择包含岗位列表的 .json 或 .csv / .txt 文件（兼容主流招聘导出字段）。'}
                </div>
                <input
                  type="file"
                  accept={importTab === 'getjobs_db' ? '.db,.sqlite' : '.json,.csv,.tsv,.txt'}
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-sm text-foreground"
                />
              </div>
            )}

            {importTab === 'single' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  placeholder="公司名称 *"
                  value={singleJob.company}
                  onChange={(e) => setSingleJob({ ...singleJob, company: e.target.value })}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  placeholder="岗位名称 *"
                  value={singleJob.title}
                  onChange={(e) => setSingleJob({ ...singleJob, title: e.target.value })}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  placeholder="薪资（如 25-35K）"
                  value={singleJob.salary}
                  onChange={(e) => setSingleJob({ ...singleJob, salary: e.target.value })}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  placeholder="城市 / HR 活跃度"
                  value={singleJob.city}
                  onChange={(e) => setSingleJob({ ...singleJob, city: e.target.value })}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <input
                  type="text"
                  placeholder="原始岗位链接（方便一键打开手动投递）"
                  value={singleJob.url}
                  onChange={(e) => setSingleJob({ ...singleJob, url: e.target.value })}
                  className="sm:col-span-2 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <textarea
                  rows={5}
                  placeholder="完整 JD 内容"
                  value={singleJob.jd}
                  onChange={(e) => setSingleJob({ ...singleJob, jd: e.target.value })}
                  className="sm:col-span-2 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="rounded-lg border border-border bg-background px-3.5 py-2 text-sm text-foreground hover:bg-accent"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === 'import'}
                onClick={() => void submitImport()}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'import' ? '正在导入并匹配…' : '确认导入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pluggable Platform & Filter Settings Modal */}
      {showSettings && draftSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="max-h-[90vh] w-full max-w-3xl space-y-5 overflow-y-auto rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-foreground">平台接入与硬拦截规则设置</h3>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="text-sm text-muted-foreground hover:text-foreground"
              >
                关闭
              </button>
            </div>

            {/* Platform Registry */}
            <div className="space-y-2.5">
              <div className="text-sm font-medium text-foreground">招聘平台配置（内置预设 + 自定义扩展）</div>
              <div className="space-y-2">
                {draftSettings.platforms.map((p, idx) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2 text-xs"
                  >
                    <label className="flex items-center gap-2 font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={p.enabled}
                        onChange={(e) => {
                          const next = [...draftSettings.platforms];
                          next[idx] = { ...p, enabled: e.target.checked };
                          setDraftSettings({ ...draftSettings, platforms: next });
                        }}
                      />
                      <span>{p.name}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {p.builtin ? '内置' : '自定义'}
                      </span>
                    </label>
                    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                      {p.note && <span className="text-[11px] text-amber-700 dark:text-amber-300">{p.note}</span>}
                      <span>每日上限</span>
                      <input
                        type="number"
                        min={0}
                        max={500}
                        value={p.dailyLimit}
                        onChange={(e) => {
                          const next = [...draftSettings.platforms];
                          next[idx] = { ...p, dailyLimit: Number(e.target.value) || 0 };
                          setDraftSettings({ ...draftSettings, platforms: next });
                        }}
                        className="w-16 rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid gap-2 rounded-xl border border-dashed border-border bg-muted/40 p-3 sm:grid-cols-4">
                <input
                  type="text"
                  placeholder="自定义平台名称"
                  value={newCustomPlatform.name}
                  onChange={(e) => setNewCustomPlatform({ ...newCustomPlatform, name: e.target.value })}
                  className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
                <input
                  type="text"
                  placeholder="标识（如 nowcoder）"
                  value={newCustomPlatform.id}
                  onChange={(e) => setNewCustomPlatform({ ...newCustomPlatform, id: e.target.value })}
                  className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
                <input
                  type="text"
                  placeholder="官网链接（可选）"
                  value={newCustomPlatform.baseUrl}
                  onChange={(e) => setNewCustomPlatform({ ...newCustomPlatform, baseUrl: e.target.value })}
                  className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
                <button
                  type="button"
                  onClick={addCustomPlatform}
                  className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
                >
                  + 添加平台
                </button>
              </div>
            </div>

            {/* Filter Rules */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <div className="text-sm font-medium text-foreground">公司黑名单（硬拦截）</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newCompanyBlock}
                    onChange={(e) => setNewCompanyBlock(e.target.value)}
                    placeholder="输入需排除的公司名"
                    className="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const v = newCompanyBlock.trim();
                      if (!v) return;
                      setDraftSettings({
                        ...draftSettings,
                        companyBlacklist: Array.from(new Set([...draftSettings.companyBlacklist, v])),
                      });
                      setNewCompanyBlock('');
                    }}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent"
                  >
                    添加
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {draftSettings.companyBlacklist.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        setDraftSettings({
                          ...draftSettings,
                          companyBlacklist: draftSettings.companyBlacklist.filter((x) => x !== c),
                        })
                      }
                      className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                    >
                      {c} ×
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-sm font-medium text-foreground">关键词黑名单（硬拦截）</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newKeywordBlock}
                    onChange={(e) => setNewKeywordBlock(e.target.value)}
                    placeholder="例如：外包、驻场、电销"
                    className="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const v = newKeywordBlock.trim();
                      if (!v) return;
                      setDraftSettings({
                        ...draftSettings,
                        keywordBlacklist: Array.from(new Set([...draftSettings.keywordBlacklist, v])),
                      });
                      setNewKeywordBlock('');
                    }}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent"
                  >
                    添加
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {draftSettings.keywordBlacklist.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        setDraftSettings({
                          ...draftSettings,
                          keywordBlacklist: draftSettings.keywordBlacklist.filter((x) => x !== k),
                        })
                      }
                      className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                    >
                      {k} ×
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-3 rounded-xl border border-border p-3.5 text-xs sm:grid-cols-4">
              <label className="flex items-center gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={draftSettings.excludeHeadhunter}
                  onChange={(e) => setDraftSettings({ ...draftSettings, excludeHeadhunter: e.target.checked })}
                />
                过滤猎头 / 代招
              </label>
              <label className="flex items-center gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={draftSettings.excludeInactiveHr}
                  onChange={(e) => setDraftSettings({ ...draftSettings, excludeInactiveHr: e.target.checked })}
                />
                过滤长期不活跃 HR
              </label>
              <label className="flex items-center gap-2 text-foreground">
                <span>面试方式：</span>
                <select
                  value={draftSettings.interviewMode}
                  onChange={(e) =>
                    setDraftSettings({
                      ...draftSettings,
                      interviewMode: e.target.value as DiscoveryInterviewMode,
                    })
                  }
                  className="rounded border border-border bg-background px-2 py-1 text-foreground"
                >
                  <option value="any">不限</option>
                  <option value="online">优先线上</option>
                  <option value="onsite">接受线下</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-foreground">
                <span>最低硬底线(K)：</span>
                <input
                  type="number"
                  min={0}
                  value={draftSettings.minSalaryK}
                  onChange={(e) =>
                    setDraftSettings({ ...draftSettings, minSalaryK: Number(e.target.value) || 0 })
                  }
                  className="w-16 rounded border border-border bg-background px-2 py-1 text-foreground"
                />
              </label>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">
                自定义招呼语风格偏好（可选）
              </label>
              <input
                type="text"
                value={draftSettings.customGreetingPrompt}
                onChange={(e) =>
                  setDraftSettings({ ...draftSettings, customGreetingPrompt: e.target.value })
                }
                placeholder="例如：优先突出做过的智能客服与工作流落地项目，语气简洁实在"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="rounded-lg border border-border bg-background px-3.5 py-2 text-sm text-foreground hover:bg-accent"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === 'save-settings'}
                onClick={() => void saveSettings()}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'save-settings' ? '保存中…' : '保存设置'}
              </button>
            </div>
          </div>
        </div>
      )}

      <CareerProfileDrawer
        open={showProfileDrawer}
        onClose={() => setShowProfileDrawer(false)}
        profile={data?.careerProfile ?? null}
        lenses={data?.lenses ?? []}
        activeLensId={activeLensId || data?.activeLensId}
        onSelectLens={(id) => setActiveLensId(id)}
        onSaved={(result) => {
          if (result.stored.preferredCities[0]) {
            setLiveCity(result.stored.preferredCities[0]);
          }
          setDroppedAlert(result.cascade?.shortlistedDropped ?? []);
        }}
        onRefresh={load}
      />

      <MaterialDetailDrawer
        open={Boolean(inspectMaterialId)}
        materialId={inspectMaterialId}
        onClose={() => setInspectMaterialId(null)}
        onUpdated={() => {
          void load();
        }}
      />
    </div>
  );
}
