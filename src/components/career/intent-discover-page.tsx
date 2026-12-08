'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Bookmark,
  Check,
  Compass,
  ExternalLink,
  EyeOff,
  FileText,
  Filter,
  Globe,
  Loader2,
  MapPin,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useRouter } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Notice } from './notice';
import { emitSummaryRefresh } from './use-dirty-guard';
import { del, patch, post, put, request } from '@/lib/career/client';
import {
  DISCOVERY_STATUS_META,
  FIT_LEVEL_META,
  type DiscoveredJobView,
  type DiscoveryListResponse,
  type DiscoveryPlatformConfig,
} from '@/lib/career/discovery-types';
import type {
  FilterCompanyScale,
  FilterDegree,
  FilterExperience,
  FilterFinancingStage,
  FilterJobType,
  FilterPublishTime,
  FilterSalaryBand,
  PlatformSearchFilters,
} from '../../../electron/main/discovery/types';

const CITY_SUGGESTIONS = [
  '全国',
  '北京',
  '上海',
  '广州',
  '深圳',
  '杭州',
  '成都',
  '南京',
  '武汉',
  '西安',
  '苏州',
  '天津',
  '重庆',
  '长沙',
  '郑州',
  '合肥',
  '厦门',
  '青岛',
  '宁波',
  '佛山',
  '东莞',
  '无锡',
];

const PLATFORM_FILTER_STORAGE_KEY = 'cw:discover:platformFilters:v1';

const DEFAULT_PLATFORM_FILTERS: Required<PlatformSearchFilters> = {
  experience: 'any',
  degree: 'any',
  salaryBand: 'any',
  companyScale: 'any',
  financingStage: 'any',
  jobType: 'any',
  publishTime: 'any',
  directRecruitOnly: false,
  extraQueryParams: '',
};

function resolveCustomBaseUrl(cfg?: DiscoveryPlatformConfig): string | undefined {
  if (!cfg || cfg.builtin) return undefined;
  return cfg.baseUrl?.trim() || undefined;
}

/** Extracts monthly upper/lower bound in K RMB for sorting & filtering. */
function parseSalaryRangeK(raw: string): { minK: number; maxK: number } {
  const s = (raw || '').replace(/,/g, '').trim();
  if (!s) return { minK: 0, maxK: 0 };
  const wanMatch = /(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*万/i.exec(s);
  if (wanMatch) {
    return { minK: Number(wanMatch[1]) * 10, maxK: Number(wanMatch[2]) * 10 };
  }
  const kMatch = /(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*[kK]?/.exec(s);
  if (kMatch) {
    const a = Number(kMatch[1]);
    const b = Number(kMatch[2]);
    if (/万/.test(s)) return { minK: a * 10, maxK: b * 10 };
    return { minK: a, maxK: b };
  }
  const single = /(\d+(?:\.\d+)?)\s*([kK万])/.exec(s);
  if (single) {
    const val = single[2] === '万' ? Number(single[1]) * 10 : Number(single[1]);
    return { minK: val, maxK: val };
  }
  return { minK: 0, maxK: 0 };
}

function matchesLocalExperience(expText: string, filter: FilterExperience): boolean {
  if (filter === 'any') return true;
  const s = (expText || '').trim();
  if (!s) return false;
  if (filter === 'student' || filter === 'fresh') return /在校|应届|不限/.test(s);
  if (filter === 'lt1') return /1年以内|一年以内|不限/.test(s);
  if (filter === 'y1_3') return /1\s*[-~～]\s*3|1-3|两年|2年/.test(s);
  if (filter === 'y3_5') return /3\s*[-~～]\s*5|3-5/.test(s);
  if (filter === 'y5_10') return /5\s*[-~～]\s*10|5-10/.test(s);
  if (filter === 'gt10') return /10年/.test(s);
  return true;
}

function matchesLocalDegree(degText: string, filter: FilterDegree): boolean {
  if (filter === 'any') return true;
  const s = (degText || '').trim();
  if (!s) return false;
  if (filter === 'associate') return /大专/.test(s);
  if (filter === 'bachelor') return /本科/.test(s);
  if (filter === 'master') return /硕士|研究生/.test(s);
  if (filter === 'phd') return /博士/.test(s);
  return true;
}

export function IntentDiscoverPage() {
  const router = useRouter();

  const [data, setData] = useState<DiscoveryListResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Intent bar & platform-aligned filters state
  const [livePlatform, setLivePlatform] = useState('boss');
  const [liveKeyword, setLiveKeyword] = useState('');
  const [liveCity, setLiveCity] = useState('');
  const [liveMaxCount, setLiveMaxCount] = useState(30);
  const [platformFilters, setPlatformFilters] = useState<Required<PlatformSearchFilters>>(
    DEFAULT_PLATFORM_FILTERS,
  );
  const [showAdvancedUrlParam, setShowAdvancedUrlParam] = useState(false);

  // Anti-trap / settings state
  const [minSalaryK, setMinSalaryK] = useState(0);
  const [excludeKeywordsText, setExcludeKeywordsText] = useState('');
  const [excludeHeadhunter, setExcludeHeadhunter] = useState(true);
  const [excludeInactiveHr, setExcludeInactiveHr] = useState(true);
  const [showBlacklistDrawer, setShowBlacklistDrawer] = useState(false);

  // Desktop Electron discovery state
  const [hasDesktopDiscovery, setHasDesktopDiscovery] = useState(false);
  const [sessionMap, setSessionMap] = useState<Record<string, boolean>>({});
  const [liveProgress, setLiveProgress] = useState<{
    phase: string;
    message: string;
    collected: number;
    enriched: number;
    total?: number;
  } | null>(null);
  const [liveAlert, setLiveAlert] = useState<string | null>(null);

  // Local Queue Filtering & Sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'active' | 'shortlisted' | 'imported' | 'all' | 'ignored'
  >('active');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [queueCityFilter, setQueueCityFilter] = useState('all');
  const [queueExpFilter, setQueueExpFilter] = useState<FilterExperience>('any');
  const [queueDegFilter, setQueueDegFilter] = useState<FilterDegree>('any');
  const [queueMinSalaryFilter, setQueueMinSalaryFilter] = useState<number>(0);
  const [queueHideHeadhunter, setQueueHideHeadhunter] = useState(false);
  const [queueActiveHrOnly, setQueueActiveHrOnly] = useState(false);
  const [queueHideFiltered, setQueueHideFiltered] = useState(false);
  const [queueSortBy, setQueueSortBy] = useState<'score' | 'recent' | 'salary'>('score');

  // Batch multi-select & confirmation state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIdxRef = useRef<number | null>(null);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState<
    null | { mode: 'selected' } | { mode: 'scope'; scope: 'ignored' | 'filtered' | 'empty_jd'; label: string }
  >(null);

  // Detail JD edit
  const [editingJd, setEditingJd] = useState(false);
  const [jdDraft, setJdDraft] = useState('');

  // Manual Paste Modal
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteMode, setPasteMode] = useState<'single' | 'bulk'>('single');
  const [singleForm, setSingleForm] = useState({
    company: '',
    title: '',
    city: '',
    salary: '',
    link: '',
    jd: '',
  });
  const [bulkPlatform, setBulkPlatform] = useState('boss');
  const [bulkText, setBulkText] = useState('');

  const seededRef = useRef(false);

  // Hydrate persisted platform filters
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(PLATFORM_FILTER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PlatformSearchFilters>;
        setPlatformFilters({ ...DEFAULT_PLATFORM_FILTERS, ...parsed });
      }
    } catch {
      // ignore invalid storage
    }
  }, []);

  const updatePlatformFilter = <K extends keyof PlatformSearchFilters>(
    key: K,
    value: Required<PlatformSearchFilters>[K],
  ) => {
    setPlatformFilters((prev) => {
      const next = { ...prev, [key]: value };
      try {
        window.localStorage.setItem(PLATFORM_FILTER_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage write failures
      }
      return next;
    });
  };

  const resetPlatformFilters = () => {
    setPlatformFilters(DEFAULT_PLATFORM_FILTERS);
    try {
      window.localStorage.removeItem(PLATFORM_FILTER_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const activePlatformFilterCount = useMemo(() => {
    let count = 0;
    if (platformFilters.experience !== 'any') count += 1;
    if (platformFilters.degree !== 'any') count += 1;
    if (platformFilters.salaryBand !== 'any') count += 1;
    if (platformFilters.companyScale !== 'any') count += 1;
    if (platformFilters.financingStage !== 'any') count += 1;
    if (platformFilters.jobType !== 'any') count += 1;
    if (platformFilters.publishTime !== 'any') count += 1;
    if (platformFilters.directRecruitOnly) count += 1;
    if (platformFilters.extraQueryParams.trim()) count += 1;
    return count;
  }, [platformFilters]);

  const load = useCallback(async () => {
    try {
      const res = await request<DiscoveryListResponse>(
        '/api/career/discovery?limit=500&includeIgnored=1',
      );
      setData(res);
      if (!seededRef.current) {
        seededRef.current = true;
        setMinSalaryK(res.settings.minSalaryK ?? 0);
        setExcludeKeywordsText((res.settings.keywordBlacklist ?? []).join('、'));
        setExcludeHeadhunter(Boolean(res.settings.excludeHeadhunter));
        setExcludeInactiveHr(Boolean(res.settings.excludeInactiveHr));
        const firstCity = res.careerProfile?.stored.preferredCities?.[0];
        if (firstCity) setLiveCity(firstCity);
        const firstDir =
          res.careerProfile?.stored.headline || res.careerProfile?.stored.targetIndustries?.[0];
        if (firstDir) setLiveKeyword(firstDir);
      }
      setSelectedId((prev) => {
        if (prev && res.items.some((i) => i.id === prev)) return prev;
        const firstActive = res.items.find((i) => i.status !== 'ignored');
        return firstActive?.id ?? res.items[0]?.id ?? null;
      });
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set(res.items.map((i) => i.id));
        const next = new Set(Array.from(prev).filter((id) => valid.has(id)));
        return next.size === prev.size ? prev : next;
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载岗位池失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.jade?.discovery : undefined;
    setHasDesktopDiscovery(Boolean(api));
    if (!api) return;
    const unsub = api.onProgress((ev) => setLiveProgress(ev));
    return () => unsub();
  }, []);

  const platforms = useMemo(() => data?.settings.platforms ?? [], [data?.settings.platforms]);

  const refreshSessions = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.jade?.discovery : undefined;
    if (!api || platforms.length === 0) return;
    try {
      const list = await api.getSessionStatus(platforms.map((p) => p.id));
      const next: Record<string, boolean> = {};
      for (const s of list) next[s.platform] = Boolean(s.loggedIn);
      setSessionMap(next);
    } catch {
      // ignore
    }
  }, [platforms]);

  useEffect(() => {
    if (hasDesktopDiscovery && platforms.length > 0) {
      void refreshSessions();
    }
  }, [hasDesktopDiscovery, platforms, refreshSessions]);

  const availableCities = useMemo(() => {
    const set = new Set<string>();
    for (const item of data?.items ?? []) {
      const base = (item.city || '').split(/[·\-\s]/)[0]?.trim();
      if (base) set.add(base);
    }
    return Array.from(set);
  }, [data?.items]);

  const deferredSearch = useDeferredValue(searchQuery);
  const filteredItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const list = (data?.items ?? []).filter((item) => {
      if (statusFilter === 'active' && item.status === 'ignored') return false;
      if (statusFilter === 'shortlisted' && item.status !== 'shortlisted') return false;
      if (
        statusFilter === 'imported' &&
        item.status !== 'imported' &&
        !item.latestDraftId &&
        !item.linkedJobId
      ) {
        return false;
      }
      if (statusFilter === 'ignored' && item.status !== 'ignored') return false;
      if (platformFilter !== 'all' && item.platform !== platformFilter) return false;
      if (queueCityFilter !== 'all' && !item.city.includes(queueCityFilter)) return false;
      if (!matchesLocalExperience(item.experience, queueExpFilter)) return false;
      if (!matchesLocalDegree(item.education, queueDegFilter)) return false;
      if (queueMinSalaryFilter > 0) {
        const range = parseSalaryRangeK(item.salary);
        if (range.maxK < queueMinSalaryFilter) return false;
      }
      if (queueHideHeadhunter && item.headhunter) return false;
      if (
        queueActiveHrOnly &&
        (!item.hrActive || /月前|半年前|去年|不活跃/.test(item.hrActive))
      ) {
        return false;
      }
      if (queueHideFiltered && item.filterReasons.length > 0) return false;
      if (q) {
        const hay = `${item.company} ${item.title} ${item.city} ${item.salary} ${item.jd}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (queueSortBy === 'recent') {
      return [...list].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    }
    if (queueSortBy === 'salary') {
      return [...list].sort(
        (a, b) => parseSalaryRangeK(b.salary).maxK - parseSalaryRangeK(a.salary).maxK,
      );
    }
    return [...list].sort((a, b) => b.matchScore - a.matchScore);
  }, [
    data?.items,
    statusFilter,
    platformFilter,
    queueCityFilter,
    queueExpFilter,
    queueDegFilter,
    queueMinSalaryFilter,
    queueHideHeadhunter,
    queueActiveHrOnly,
    queueHideFiltered,
    queueSortBy,
    deferredSearch,
  ]);

  const selectedJob = useMemo<DiscoveredJobView | null>(
    () => filteredItems.find((i) => i.id === selectedId) ?? filteredItems[0] ?? null,
    [filteredItems, selectedId],
  );

  useEffect(() => {
    setEditingJd(false);
    setJdDraft(selectedJob?.jd ?? '');
  }, [selectedJob?.id, selectedJob?.jd]);

  const allFilteredSelected =
    filteredItems.length > 0 && filteredItems.every((i) => selectedIds.has(i.id));

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const item of filteredItems) next.delete(item.id);
      } else {
        for (const item of filteredItems) next.add(item.id);
      }
      return next;
    });
  };

  const invertSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredItems) {
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const toggleItemSelect = (id: string, index: number, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null) {
        const start = Math.min(lastClickedIdxRef.current, index);
        const end = Math.max(lastClickedIdxRef.current, index);
        const shouldCheck = !prev.has(id);
        for (let i = start; i <= end; i += 1) {
          const targetId = filteredItems[i]?.id;
          if (!targetId) continue;
          if (shouldCheck) next.add(targetId);
          else next.delete(targetId);
        }
      } else {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      lastClickedIdxRef.current = index;
      return next;
    });
  };

  const runBatchAction = async (
    payload:
      | { action: 'delete'; ids?: string[]; scope?: 'selected' | 'ignored' | 'filtered' | 'empty_jd' }
      | { action: 'set_status'; ids: string[]; status: DiscoveredJobView['status'] }
      | { action: 'blacklist_companies'; ids: string[]; removeJobs?: boolean },
    successLabel: string,
  ) => {
    setBusyKey('batch');
    setError(null);
    try {
      const res = await post<{ affected: number; blacklistedCompanies?: string[] }>(
        '/api/career/discovery/batch',
        payload,
      );
      toast.success(`${successLabel}（共处理 ${res.affected} 条）`);
      setNotice(`${successLabel}（${res.affected} 条）`);
      if (payload.action === 'delete' || payload.action === 'blacklist_companies') {
        setSelectedIds(new Set());
      }
      setConfirmBatchDelete(null);
      await load();
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量操作失败');
    } finally {
      setBusyKey(null);
    }
  };

  const saveIntentRules = async (
    rescore = true,
    overrideBlacklist?: string[],
  ) => {
    if (!data?.settings) return;
    setBusyKey('save-intent');
    setError(null);
    setNotice(null);
    try {
      const parsedExclude = excludeKeywordsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await put('/api/career/discovery/settings', {
        ...data.settings,
        minSalaryK: Number(minSalaryK) || 0,
        keywordBlacklist: parsedExclude,
        companyBlacklist: overrideBlacklist ?? data.settings.companyBlacklist,
        excludeHeadhunter: excludeHeadhunter || platformFilters.directRecruitOnly,
        excludeInactiveHr,
      });
      if (rescore) {
        await post('/api/career/discovery/rescore', {});
      }
      toast.success('避坑规则已更新并重算匹配度');
      setNotice('已保存期望薪资、屏蔽词与黑名单规则，并刷新当前岗位池匹配分。');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存规则失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleLiveResult = async (res: {
    status: string;
    platform: string;
    jobs: unknown[];
    message: string;
    warnings: string[];
  }) => {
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
      const warnSuffix = res.warnings.length > 0 ? `；提示：${res.warnings.join(' ')}` : '';
      const msg = `${res.message}；新增 ${imported.imported} 条、更新 ${imported.updated} 条${
        imported.filteredCount > 0 ? `（按屏蔽规则标记 ${imported.filteredCount} 条）` : ''
      }${warnSuffix}`;
      setNotice(msg);
      toast.success(msg);
      await load();
      if (imported.items[0]?.id) setSelectedId(imported.items[0].id);
      emitSummaryRefresh();
    } else if (res.status === 'error') {
      setError(res.message);
    } else {
      setNotice(res.message);
    }
  };

  const runLiveSearch = async () => {
    const api = window.jade?.discovery;
    if (!api) return;
    const keyword = liveKeyword.trim();
    if (!keyword && (livePlatform === 'boss' || livePlatform === 'liepin')) {
      setError('请先输入岗位意向关键词（例如：AI 产品经理）');
      return;
    }
    const cfg = platforms.find((p) => p.id === livePlatform);
    setBusyKey('live-scan');
    setError(null);
    setNotice(null);
    setLiveAlert(null);
    setLiveProgress({
      phase: 'opening',
      message: `正在按设定筛选条件启动 ${cfg?.name ?? livePlatform} 采岗（目标 ${liveMaxCount} 条）…`,
      collected: 0,
      enriched: 0,
      total: liveMaxCount,
    });
    try {
      const res = await api.runSearch({
        platform: livePlatform,
        keyword,
        city: liveCity.trim() || undefined,
        maxCount: liveMaxCount,
        enrichDetails: true,
        customBaseUrl: resolveCustomBaseUrl(cfg),
        filters: platformFilters,
      });
      await handleLiveResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '自动采岗失败');
    } finally {
      setBusyKey(null);
      setLiveProgress(null);
      await refreshSessions();
    }
  };

  const stopLiveSearch = async () => {
    const api = window.jade?.discovery;
    if (!api) return;
    await api.abortSearch().catch(() => {});
    setNotice('已发送停止采集指令');
  };

  const captureCurrentPage = async () => {
    const api = window.jade?.discovery;
    if (!api) return;
    const cfg = platforms.find((p) => p.id === livePlatform);
    setBusyKey('live-scan');
    setError(null);
    setNotice(null);
    setLiveAlert(null);
    try {
      const res = await api.captureCurrentPage({
        platform: livePlatform,
        maxCount: liveMaxCount,
        enrichDetails: true,
        customBaseUrl: resolveCustomBaseUrl(cfg),
      });
      await handleLiveResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '抓取当前页面失败');
    } finally {
      setBusyKey(null);
    }
  };

  const openLoginWindow = async () => {
    const api = window.jade?.discovery;
    if (!api) return;
    const cfg = platforms.find((p) => p.id === livePlatform);
    setLiveAlert(null);
    try {
      const st = await api.openLoginWindow({
        platform: livePlatform,
        url: resolveCustomBaseUrl(cfg),
      });
      if (st?.loadError) {
        setLiveAlert(`页面加载异常：${st.loadError}`);
      } else {
        setNotice(`已打开 ${cfg?.name ?? livePlatform} 独立浏览窗，登录后可点击「开始采岗」或「抓取当前页」。`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '打开浏览窗失败');
    } finally {
      await refreshSessions();
    }
  };

  const goTailorJob = async (job: DiscoveredJobView) => {
    if (job.latestDraftId) {
      router.push(`/career/jobs/${job.latestDraftId}?from=discover`);
      return;
    }
    setBusyKey(`promote:${job.id}`);
    setError(null);
    try {
      const res = await post<{ jobId: string; draftId: string | null }>(
        `/api/career/discovery/${job.id}/promote`,
        { createDraft: true },
      );
      emitSummaryRefresh();
      if (res.draftId) {
        router.push(`/career/jobs/${res.draftId}?from=discover`);
      } else {
        setError('请先在 A 区导入或填写简历底稿，再进入 C 区定制。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '转入定制失败');
    } finally {
      setBusyKey(null);
    }
  };

  const updateStatus = async (job: DiscoveredJobView, nextStatus: DiscoveredJobView['status']) => {
    setBusyKey(`status:${job.id}`);
    try {
      await patch(`/api/career/discovery/${job.id}`, { status: nextStatus });
      await load();
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setBusyKey(null);
    }
  };

  const blockCompany = async (company: string) => {
    setBusyKey(`block:${company}`);
    try {
      await post('/api/career/discovery/blacklist', { company });
      toast.success(`已将「${company}」加入企业黑名单`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '拉黑企业失败');
    } finally {
      setBusyKey(null);
    }
  };

  const deleteJob = async (job: DiscoveredJobView) => {
    setBusyKey(`del:${job.id}`);
    try {
      await del(`/api/career/discovery/${job.id}`);
      toast.success(`已移除「${job.company} · ${job.title}」`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除岗位失败');
    } finally {
      setBusyKey(null);
    }
  };

  const saveJd = async (job: DiscoveredJobView) => {
    setBusyKey(`jd:${job.id}`);
    try {
      await patch(`/api/career/discovery/${job.id}`, { jd: jdDraft });
      setEditingJd(false);
      toast.success('JD 已更新并刷新匹配分');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新 JD 失败');
    } finally {
      setBusyKey(null);
    }
  };

  const submitSingleQuickTailor = async () => {
    if (!singleForm.jd.trim()) {
      setError('请粘贴岗位 JD 内容');
      return;
    }
    setBusyKey('quick-tailor');
    setError(null);
    try {
      const res = await post<{ job: { id: string }; draftId: string }>(
        '/api/career/jobs/quick-tailor',
        {
          company: singleForm.company.trim() || '目标公司',
          title: singleForm.title.trim() || '目标岗位',
          city: singleForm.city.trim(),
          salary: singleForm.salary.trim(),
          link: singleForm.link.trim(),
          jd: singleForm.jd.trim(),
        },
      );
      toast.success('已创建目标岗位，正在进入 C 区 AI 定制');
      setShowPasteModal(false);
      setSingleForm({ company: '', title: '', city: '', salary: '', link: '', jd: '' });
      emitSummaryRefresh();
      router.push(`/career/jobs/${res.draftId}?from=discover`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建定制任务失败');
    } finally {
      setBusyKey(null);
    }
  };

  const submitBulkImport = async () => {
    const trimmed = bulkText.trim();
    if (!trimmed) return;
    setBusyKey('bulk-import');
    setError(null);
    try {
      const isJson = trimmed.startsWith('{') || trimmed.startsWith('[');
      const res = await post<{
        imported: number;
        updated: number;
        filteredCount: number;
        items: DiscoveredJobView[];
      }>('/api/career/discovery/import', {
        format: isJson ? 'json' : 'text',
        platform: bulkPlatform,
        ...(isJson ? { json: JSON.parse(trimmed) } : { text: trimmed }),
      });
      toast.success(`已导入：新增 ${res.imported} 条，更新 ${res.updated} 条`);
      setShowPasteModal(false);
      setBulkText('');
      await load();
      if (res.items[0]?.id) setSelectedId(res.items[0].id);
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量导入失败');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Intent & Platform-Aligned Capture Bar */}
      <section className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-foreground">
                B · 意向采岗
              </h1>
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                当前队列 {data?.stats.total ?? 0} 条 · 高匹配 {data?.stats.highMatch ?? 0} 条
              </span>
              {activePlatformFilterCount > 0 && (
                <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                  已启用 {activePlatformFilterCount} 项网站筛选
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              筛选条件会自动同步映射到 BOSS直聘 / 猎聘 搜索链接，支持自动滚动与翻页突破单页 15 条上限；采集后可多选清理、收藏或直接送入 C 区定制。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowBlacklistDrawer((v) => !v)}
            >
              <Filter className="mr-1 h-3.5 w-3.5" />
              避坑/黑名单
              {(data?.settings.companyBlacklist?.length ?? 0) > 0
                ? ` (${data?.settings.companyBlacklist.length})`
                : ''}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setPasteMode('single');
                setShowPasteModal(true);
              }}
              className="bg-brand text-brand-foreground hover:bg-brand-hover"
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              手动粘贴 JD
            </Button>
          </div>
        </div>

        {/* Core Intent Search Row */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-12">
          <div className="md:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              采集渠道
            </label>
            <select
              value={livePlatform}
              onChange={(e) => setLivePlatform(e.target.value)}
              className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="boss">BOSS直聘 {sessionMap.boss ? '· 已登录' : ''}</option>
              <option value="liepin">猎聘 {sessionMap.liepin ? '· 已登录' : ''}</option>
              {platforms
                .filter((p) => p.id !== 'boss' && p.id !== 'liepin')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              意向岗位关键词
            </label>
            <input
              type="text"
              value={liveKeyword}
              onChange={(e) => setLiveKeyword(e.target.value)}
              placeholder="如：AI 产品经理 / B端中台"
              className="h-9 w-full rounded-md border border-border bg-background px-3 text-xs text-foreground"
            />
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              期望城市
            </label>
            <input
              type="text"
              list="discover-city-list"
              value={liveCity}
              onChange={(e) => setLiveCity(e.target.value)}
              placeholder="全国 / 北京 / 上海..."
              className="h-9 w-full rounded-md border border-border bg-background px-3 text-xs text-foreground"
            />
            <datalist id="discover-city-list">
              {CITY_SUGGESTIONS.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>采集条数</span>
              <span className="flex gap-1">
                {[15, 30, 50, 80].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setLiveMaxCount(n)}
                    className={`rounded px-1 text-[10px] ${
                      liveMaxCount === n
                        ? 'bg-foreground text-background'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </span>
            </label>
            <input
              type="number"
              min={5}
              max={100}
              value={liveMaxCount}
              onChange={(e) =>
                setLiveMaxCount(Math.min(100, Math.max(5, Number(e.target.value) || 30)))
              }
              className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
            />
          </div>

          <div className="flex flex-wrap items-end gap-1.5 md:col-span-3">
            {hasDesktopDiscovery ? (
              <>
                {busyKey === 'live-scan' ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => void stopLiveSearch()}
                    className="h-9 flex-1"
                  >
                    <Square className="mr-1 h-3.5 w-3.5 fill-current" />
                    停止采集
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    onClick={() => void runLiveSearch()}
                    className="h-9 flex-1 bg-foreground text-background hover:bg-foreground/90"
                  >
                    <Play className="mr-1 h-3.5 w-3.5" />
                    开始采岗
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void openLoginWindow()}
                  className="h-9"
                  title="打开内置浏览器登录或手动切筛选"
                >
                  <Globe className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyKey === 'live-scan'}
                  onClick={() => void captureCurrentPage()}
                  className="h-9 text-xs"
                >
                  抓取当前页
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setPasteMode('bulk');
                  setShowPasteModal(true);
                }}
                className="h-9 w-full"
              >
                网页端批量粘贴导入 JD
              </Button>
            )}
          </div>
        </div>

        {/* Platform-Aligned Filters Strip */}
        <div className="mt-3 rounded-lg border border-border/80 bg-muted/25 p-3 text-xs">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
              招聘网站同步筛选（自动拼接到 BOSS直聘 / 猎聘 搜索参数）
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAdvancedUrlParam((v) => !v)}
                className="text-[11px] text-sky-700 hover:underline dark:text-sky-300"
              >
                {showAdvancedUrlParam ? '收起附加参数' : '+ 附加 URL 参数'}
              </button>
              {activePlatformFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetPlatformFilters}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置筛选
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">工作经验</label>
              <select
                value={platformFilters.experience}
                onChange={(e) =>
                  updatePlatformFilter('experience', e.target.value as FilterExperience)
                }
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限经验</option>
                <option value="student">在校生</option>
                <option value="fresh">应届生</option>
                <option value="lt1">1年以内</option>
                <option value="y1_3">1-3年</option>
                <option value="y3_5">3-5年</option>
                <option value="y5_10">5-10年</option>
                <option value="gt10">10年以上</option>
              </select>
            </div>

            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">学历要求</label>
              <select
                value={platformFilters.degree}
                onChange={(e) => updatePlatformFilter('degree', e.target.value as FilterDegree)}
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限学历</option>
                <option value="associate">大专</option>
                <option value="bachelor">本科</option>
                <option value="master">硕士</option>
                <option value="phd">博士</option>
              </select>
            </div>

            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">薪资范围</label>
              <select
                value={platformFilters.salaryBand}
                onChange={(e) =>
                  updatePlatformFilter('salaryBand', e.target.value as FilterSalaryBand)
                }
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限薪资</option>
                <option value="lt10k">10K以下</option>
                <option value="k10_20">10-20K</option>
                <option value="k20_35">20-35K</option>
                <option value="k20_50">20-50K</option>
                <option value="gt50k">50K以上</option>
              </select>
            </div>

            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">公司规模</label>
              <select
                value={platformFilters.companyScale}
                onChange={(e) =>
                  updatePlatformFilter('companyScale', e.target.value as FilterCompanyScale)
                }
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限规模</option>
                <option value="s0_99">0-99人</option>
                <option value="s100_499">100-499人</option>
                <option value="s500_999">500-999人</option>
                <option value="s1000_9999">1000-9999人</option>
                <option value="gt10000">10000人以上</option>
              </select>
            </div>

            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">融资阶段</label>
              <select
                value={platformFilters.financingStage}
                onChange={(e) =>
                  updatePlatformFilter('financingStage', e.target.value as FilterFinancingStage)
                }
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限阶段</option>
                <option value="angel">未融资 / 天使</option>
                <option value="a">A轮</option>
                <option value="b">B轮</option>
                <option value="c">C轮</option>
                <option value="d_plus">D轮及以上</option>
                <option value="listed">已上市</option>
                <option value="no_need">不需要融资</option>
              </select>
            </div>

            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">
                求职类型（BOSS）
              </label>
              <select
                value={platformFilters.jobType}
                onChange={(e) => updatePlatformFilter('jobType', e.target.value as FilterJobType)}
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限类型</option>
                <option value="fulltime">全职</option>
                <option value="parttime">兼职 / 实习</option>
              </select>
            </div>

            <div>
              <label className="mb-0.5 block text-[10px] text-muted-foreground">
                发布时间（猎聘）
              </label>
              <select
                value={platformFilters.publishTime}
                onChange={(e) =>
                  updatePlatformFilter('publishTime', e.target.value as FilterPublishTime)
                }
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="any">不限时间</option>
                <option value="d1">一天内</option>
                <option value="d3">三天内</option>
                <option value="d7">一周内</option>
                <option value="d30">一月内</option>
              </select>
            </div>

            <div className="flex items-end pb-1">
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={platformFilters.directRecruitOnly}
                  onChange={(e) => updatePlatformFilter('directRecruitOnly', e.target.checked)}
                />
                <span>仅企业直招</span>
              </label>
            </div>
          </div>

          {showAdvancedUrlParam && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2">
              <span className="text-[11px] text-muted-foreground">附加查询参数：</span>
              <input
                type="text"
                value={platformFilters.extraQueryParams}
                onChange={(e) => updatePlatformFilter('extraQueryParams', e.target.value)}
                placeholder="例如：industry=100020&position=100101"
                className="h-7 min-w-[260px] flex-1 rounded border border-border bg-background px-2 text-xs text-foreground"
              />
            </div>
          )}
        </div>

        {/* Collapsible Anti-Trap & Company Blacklist Settings */}
        {showBlacklistDrawer && (
          <div className="mt-3 space-y-3 rounded-lg border border-border bg-muted/30 p-3.5 text-xs">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-2">
                <label className="mb-1 block font-medium text-muted-foreground">
                  最低月薪门槛 (K)
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={minSalaryK}
                  onChange={(e) => setMinSalaryK(Number(e.target.value) || 0)}
                  className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                />
              </div>
              <div className="md:col-span-5">
                <label className="mb-1 block font-medium text-muted-foreground">
                  岗位屏蔽词（空格或逗号分隔）
                </label>
                <input
                  type="text"
                  value={excludeKeywordsText}
                  onChange={(e) => setExcludeKeywordsText(e.target.value)}
                  placeholder="如：外包 销售 驻场 兼职 保险"
                  className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4 md:col-span-3 md:pt-5">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={excludeHeadhunter}
                    onChange={(e) => setExcludeHeadhunter(e.target.checked)}
                  />
                  <span>过滤猎头</span>
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={excludeInactiveHr}
                    onChange={(e) => setExcludeInactiveHr(e.target.checked)}
                  />
                  <span>过滤不活跃 HR</span>
                </label>
              </div>
              <div className="flex items-end justify-end md:col-span-2">
                <Button
                  size="xs"
                  disabled={busyKey === 'save-intent'}
                  onClick={() => void saveIntentRules(true)}
                  className="bg-brand text-brand-foreground hover:bg-brand-hover"
                >
                  <RefreshCw className="mr-1 h-3 w-3" />
                  保存并重算
                </Button>
              </div>
            </div>

            {(data?.settings.companyBlacklist?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                <span className="font-medium text-muted-foreground">已拉黑企业：</span>
                {data?.settings.companyBlacklist.map((comp) => (
                  <span
                    key={comp}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-foreground"
                  >
                    {comp}
                    <button
                      type="button"
                      aria-label={`移出黑名单 ${comp}`}
                      onClick={() => {
                        const next = (data?.settings.companyBlacklist ?? []).filter(
                          (c) => c !== comp,
                        );
                        void saveIntentRules(true, next);
                      }}
                      className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {liveProgress && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
            <div className="flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                {liveProgress.message}（卡片 {liveProgress.collected} 条 · 详情{' '}
                {liveProgress.enriched} 条）
              </span>
            </div>
            <button
              type="button"
              onClick={() => void stopLiveSearch()}
              className="rounded border border-sky-300 px-2 py-0.5 text-[11px] font-medium hover:bg-sky-100 dark:border-sky-700 dark:hover:bg-sky-900"
            >
              停止
            </button>
          </div>
        )}
        {liveAlert && (
          <div className="mt-3">
            <Notice tone="info">{liveAlert}</Notice>
          </div>
        )}
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {/* Split List / Detail Workbench */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Column: Multi-Filter, Sort, Multi-Select Queue */}
        <section className="flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:col-span-5 lg:max-h-[78vh]">
          <div className="space-y-2 border-b border-border p-3.5">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="筛选公司、岗位、城市或 JD 关键词…"
                  className="h-8 w-full rounded-md border border-border bg-background pr-3 pl-8 text-xs text-foreground"
                />
              </div>
              <select
                value={queueSortBy}
                onChange={(e) => setQueueSortBy(e.target.value as 'score' | 'recent' | 'salary')}
                className="h-8 rounded-md border border-border bg-background px-2 text-[11px] text-foreground"
              >
                <option value="score">按匹配分</option>
                <option value="recent">按最新采集</option>
                <option value="salary">按薪资高→低</option>
              </select>
            </div>

            {/* Secondary Queue Filter Row */}
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <select
                value={queueCityFilter}
                onChange={(e) => setQueueCityFilter(e.target.value)}
                className="h-7 rounded border border-border bg-background px-1.5 text-[11px] text-foreground"
              >
                <option value="all">全部城市</option>
                {availableCities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={queueExpFilter}
                onChange={(e) => setQueueExpFilter(e.target.value as FilterExperience)}
                className="h-7 rounded border border-border bg-background px-1.5 text-[11px] text-foreground"
              >
                <option value="any">全部经验</option>
                <option value="fresh">在校/应届/不限</option>
                <option value="y1_3">1-3年</option>
                <option value="y3_5">3-5年</option>
                <option value="y5_10">5-10年</option>
                <option value="gt10">10年以上</option>
              </select>
              <select
                value={queueDegFilter}
                onChange={(e) => setQueueDegFilter(e.target.value as FilterDegree)}
                className="h-7 rounded border border-border bg-background px-1.5 text-[11px] text-foreground"
              >
                <option value="any">全部学历</option>
                <option value="associate">大专</option>
                <option value="bachelor">本科</option>
                <option value="master">硕士</option>
                <option value="phd">博士</option>
              </select>
              <select
                value={queueMinSalaryFilter}
                onChange={(e) => setQueueMinSalaryFilter(Number(e.target.value) || 0)}
                className="h-7 rounded border border-border bg-background px-1.5 text-[11px] text-foreground"
              >
                <option value={0}>不限薪资</option>
                <option value={15}>上限 ≥15K</option>
                <option value={20}>上限 ≥20K</option>
                <option value={25}>上限 ≥25K</option>
                <option value={30}>上限 ≥30K</option>
                <option value={40}>上限 ≥40K</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'active', label: '活跃队列' },
                    { id: 'shortlisted', label: '★ 已收藏' },
                    { id: 'imported', label: '已送入定制' },
                    { id: 'ignored', label: '已忽略' },
                    { id: 'all', label: '全部' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setStatusFilter(t.id)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium ${
                      statusFilter === t.id
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <select
                value={platformFilter}
                onChange={(e) => setPlatformFilter(e.target.value)}
                className="h-7 rounded border border-border bg-background px-2 text-[11px] text-foreground"
              >
                <option value="all">全部渠道</option>
                <option value="boss">BOSS直聘</option>
                <option value="liepin">猎聘</option>
                <option value="manual">手动粘贴</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="checkbox"
                  checked={queueHideHeadhunter}
                  onChange={(e) => setQueueHideHeadhunter(e.target.checked)}
                />
                隐藏猎头
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="checkbox"
                  checked={queueActiveHrOnly}
                  onChange={(e) => setQueueActiveHrOnly(e.target.checked)}
                />
                仅活跃HR
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="checkbox"
                  checked={queueHideFiltered}
                  onChange={(e) => setQueueHideFiltered(e.target.checked)}
                />
                隐藏规则拦截
              </label>
            </div>

            {/* Batch Select & Queue Cleanup Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px]">
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                  />
                  全选 ({filteredItems.length})
                </label>
                <button
                  type="button"
                  onClick={invertSelection}
                  className="text-muted-foreground hover:text-foreground"
                >
                  反选
                </button>
                {selectedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    清空({selectedIds.size})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setConfirmBatchDelete({
                      mode: 'scope',
                      scope: 'ignored',
                      label: '全部「已忽略」岗位',
                    })
                  }
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  清已忽略
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmBatchDelete({
                      mode: 'scope',
                      scope: 'filtered',
                      label: '全部命中屏蔽规则的岗位',
                    })
                  }
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  清拦截项
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmBatchDelete({
                      mode: 'scope',
                      scope: 'empty_jd',
                      label: '全部无 JD 空壳岗位',
                    })
                  }
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  清无JD
                </button>
              </div>
            </div>

            {/* Active Selection Batch Action Bar */}
            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-sky-200 bg-sky-50/80 px-2.5 py-2 text-[11px] dark:border-sky-800 dark:bg-sky-950/50">
                <span className="font-semibold text-sky-900 dark:text-sky-200">
                  已选 {selectedIds.size} 项（按 Shift 可区间多选）
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busyKey === 'batch'}
                    onClick={() =>
                      void runBatchAction(
                        {
                          action: 'set_status',
                          ids: Array.from(selectedIds),
                          status: 'shortlisted',
                        },
                        '已批量收藏',
                      )
                    }
                  >
                    ★ 收藏
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busyKey === 'batch'}
                    onClick={() =>
                      void runBatchAction(
                        {
                          action: 'set_status',
                          ids: Array.from(selectedIds),
                          status: statusFilter === 'ignored' ? 'new' : 'ignored',
                        },
                        statusFilter === 'ignored' ? '已批量恢复' : '已批量忽略',
                      )
                    }
                  >
                    {statusFilter === 'ignored' ? '恢复' : '忽略'}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busyKey === 'batch'}
                    onClick={() =>
                      void runBatchAction(
                        {
                          action: 'blacklist_companies',
                          ids: Array.from(selectedIds),
                          removeJobs: false,
                        },
                        '已拉黑所选公司并忽略其岗位',
                      )
                    }
                  >
                    拉黑公司
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={busyKey === 'batch'}
                    onClick={() => setConfirmBatchDelete({ mode: 'selected' })}
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    删除({selectedIds.size})
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 divide-y divide-border overflow-y-auto">
            {loading ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
                正在加载岗位列表…
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-muted-foreground">
                当前筛选下暂无岗位。可调整筛选条件、启动采岗或点击「手动粘贴 JD」。
              </div>
            ) : (
              filteredItems.map((job, idx) => {
                const active = selectedJob?.id === job.id;
                const checked = selectedIds.has(job.id);
                const fit = FIT_LEVEL_META[job.fitLevel] ?? FIT_LEVEL_META.unknown;
                const stMeta = DISCOVERY_STATUS_META[job.status] ?? DISCOVERY_STATUS_META.new;
                return (
                  <div
                    key={job.id}
                    onClick={() => setSelectedId(job.id)}
                    className={`flex cursor-pointer items-start gap-2.5 px-3.5 py-3 transition-colors ${
                      active ? 'bg-accent/70' : 'hover:bg-muted/40'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`选择 ${job.company} ${job.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleItemSelect(job.id, idx, e.shiftKey);
                      }}
                      onChange={() => {}}
                      className="mt-1 shrink-0 cursor-pointer"
                    />
                    <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-foreground">
                            {job.title}
                          </span>
                          {job.salary && (
                            <span className="shrink-0 text-xs font-semibold text-amber-600 dark:text-amber-400">
                              {job.salary}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground/85">{job.company}</span>
                          {job.city && (
                            <>
                              <span>·</span>
                              <span>{job.city}</span>
                            </>
                          )}
                          {job.experience && (
                            <>
                              <span>·</span>
                              <span>{job.experience}</span>
                            </>
                          )}
                          {job.education && (
                            <>
                              <span>·</span>
                              <span>{job.education}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${fit.badge}`}
                        >
                          {job.matchScore > 0 ? `${job.matchScore}分` : fit.label}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${stMeta.badge}`}
                        >
                          {job.latestDraftId ? '已建定制稿' : stMeta.label}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right Detail */}
        <section className="flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:col-span-7 lg:max-h-[78vh]">
          {!selectedJob ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center text-sm text-muted-foreground">
              <Compass className="mb-3 h-8 w-8 text-muted-foreground/60" />
              从左侧选择一条岗位，即可查看完整 JD 并一键送入 C 区定制专属简历。
            </div>
          ) : (
            <>
              {/* Sticky Job Header & Primary CTA */}
              <div className="space-y-3 border-b border-border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold text-foreground">{selectedJob.title}</h2>
                      {selectedJob.salary && (
                        <span className="rounded-md bg-amber-50 px-2 py-0.5 text-sm font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                          {selectedJob.salary}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">{selectedJob.company}</span>
                      {selectedJob.city && (
                        <span className="inline-flex items-center gap-0.5">
                          <MapPin className="h-3 w-3" />
                          {selectedJob.city}
                        </span>
                      )}
                      {selectedJob.experience && <span>· {selectedJob.experience}</span>}
                      {selectedJob.education && <span>· {selectedJob.education}</span>}
                      <span>· {selectedJob.platformName}</span>
                      {selectedJob.hrName && <span>· {selectedJob.hrName}</span>}
                      {selectedJob.hrActive && <span>· {selectedJob.hrActive}</span>}
                    </div>
                  </div>

                  <Button
                    size="sm"
                    disabled={busyKey === `promote:${selectedJob.id}`}
                    onClick={() => void goTailorJob(selectedJob)}
                    className="bg-brand px-4 text-brand-foreground hover:bg-brand-hover"
                  >
                    {busyKey === `promote:${selectedJob.id}` ? (
                      <>
                        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                        准备定制工作台…
                      </>
                    ) : (
                      <>
                        <Sparkles className="mr-1.5 h-4 w-4" />
                        {selectedJob.latestDraftId ? '继续定制这份简历 →' : '✨ 去 AI 定制这份简历 →'}
                      </>
                    )}
                  </Button>
                </div>

                {/* Secondary Action Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="xs"
                      variant={selectedJob.status === 'shortlisted' ? 'default' : 'outline'}
                      disabled={busyKey === `status:${selectedJob.id}`}
                      onClick={() =>
                        void updateStatus(
                          selectedJob,
                          selectedJob.status === 'shortlisted' ? 'new' : 'shortlisted',
                        )
                      }
                    >
                      <Bookmark className="mr-1 h-3 w-3" />
                      {selectedJob.status === 'shortlisted' ? '已收藏' : '收藏'}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyKey === `status:${selectedJob.id}`}
                      onClick={() =>
                        void updateStatus(
                          selectedJob,
                          selectedJob.status === 'ignored' ? 'new' : 'ignored',
                        )
                      }
                    >
                      <EyeOff className="mr-1 h-3 w-3" />
                      {selectedJob.status === 'ignored' ? '恢复关注' : '忽略'}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyKey === `block:${selectedJob.company}`}
                      onClick={() => void blockCompany(selectedJob.company)}
                    >
                      <Ban className="mr-1 h-3 w-3" />
                      拉黑公司
                    </Button>
                    {selectedJob.url && (
                      <a
                        href={selectedJob.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <ExternalLink className="h-3 w-3" />
                        原岗位链接
                      </a>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busyKey === `del:${selectedJob.id}`}
                    onClick={() => void deleteJob(selectedJob)}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                    移除
                  </button>
                </div>
              </div>

              {/* Quick Fit Summary + Full JD */}
              <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
                {(selectedJob.highlights.length > 0 ||
                  selectedJob.missingSkills.length > 0 ||
                  selectedJob.filterReasons.length > 0) && (
                  <div className="space-y-2 rounded-lg border border-border/80 bg-muted/30 p-3">
                    {selectedJob.filterReasons.length > 0 && (
                      <div className="text-amber-700 dark:text-amber-300">
                        规则提示：{selectedJob.filterReasons.join('；')}
                      </div>
                    )}
                    {selectedJob.highlights.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-emerald-700 dark:text-emerald-300">
                          命中点：
                        </span>
                        {selectedJob.highlights.slice(0, 6).map((h, i) => (
                          <span
                            key={i}
                            className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                          >
                            {h}
                          </span>
                        ))}
                      </div>
                    )}
                    {selectedJob.missingSkills.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-muted-foreground">待在 C 区补强：</span>
                        {selectedJob.missingSkills.slice(0, 6).map((m, i) => (
                          <span
                            key={i}
                            className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {m}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                      岗位职责与任职要求（JD 原文）
                    </h3>
                    <button
                      type="button"
                      onClick={() => setEditingJd((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                    >
                      <Pencil className="h-3 w-3" />
                      {editingJd ? '取消编辑' : '编辑 / 补全 JD'}
                    </button>
                  </div>

                  {editingJd ? (
                    <div className="space-y-2">
                      <textarea
                        rows={12}
                        value={jdDraft}
                        onChange={(e) => setJdDraft(e.target.value)}
                        placeholder="粘贴完整 JD 内容，方便 C 区 AI 精准定制…"
                        className="w-full rounded-md border border-border bg-background p-3 text-xs leading-6 text-foreground"
                      />
                      <div className="flex justify-end gap-2">
                        <Button size="xs" variant="ghost" onClick={() => setEditingJd(false)}>
                          取消
                        </Button>
                        <Button
                          size="xs"
                          disabled={busyKey === `jd:${selectedJob.id}`}
                          onClick={() => void saveJd(selectedJob)}
                          className="bg-brand text-brand-foreground hover:bg-brand-hover"
                        >
                          <Check className="mr-1 h-3 w-3" />
                          保存 JD
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap rounded-lg border border-border/70 bg-background p-4 font-sans text-xs leading-6 text-foreground">
                      {selectedJob.jd?.trim() ||
                        '暂无详细 JD 文本。可点击右上角「编辑 / 补全 JD」粘贴完整岗位描述后直接送入 C 区定制。'}
                    </pre>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Confirm Batch Delete Modal */}
      {confirmBatchDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <h2 className="text-base font-bold text-foreground">确认批量移除岗位</h2>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              {confirmBatchDelete.mode === 'selected'
                ? `即将从岗位池永久删除已勾选的 ${selectedIds.size} 条岗位记录（已转入 C 区的定制草稿不受影响）。`
                : `即将从岗位池永久清理${confirmBatchDelete.label}。该操作不可撤销，确认继续？`}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirmBatchDelete(null)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busyKey === 'batch'}
                onClick={() => {
                  if (confirmBatchDelete.mode === 'selected') {
                    void runBatchAction(
                      { action: 'delete', ids: Array.from(selectedIds), scope: 'selected' },
                      '已批量删除选中岗位',
                    );
                  } else {
                    void runBatchAction(
                      { action: 'delete', scope: confirmBatchDelete.scope },
                      `已清理${confirmBatchDelete.label}`,
                    );
                  }
                }}
              >
                {busyKey === 'batch' ? '处理中…' : '确认删除'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Paste JD Modal */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-foreground">手动录入目标岗位</h2>
                <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setPasteMode('single')}
                    className={`rounded px-2.5 py-1 font-medium ${
                      pasteMode === 'single'
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground'
                    }`}
                  >
                    单岗直达 AI 定制
                  </button>
                  <button
                    type="button"
                    onClick={() => setPasteMode('bulk')}
                    className={`rounded px-2.5 py-1 font-medium ${
                      pasteMode === 'bulk'
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground'
                    }`}
                  >
                    批量粘贴进岗位池
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pasteMode === 'single' ? (
              <div className="mt-4 space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    value={singleForm.company}
                    onChange={(e) => setSingleForm((p) => ({ ...p, company: e.target.value }))}
                    placeholder="目标公司（如：某新能源科技公司）"
                    className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
                  />
                  <input
                    type="text"
                    value={singleForm.title}
                    onChange={(e) => setSingleForm((p) => ({ ...p, title: e.target.value }))}
                    placeholder="岗位名称（如：AI 产品经理）"
                    className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
                  />
                  <input
                    type="text"
                    value={singleForm.city}
                    onChange={(e) => setSingleForm((p) => ({ ...p, city: e.target.value }))}
                    placeholder="工作城市（选填）"
                    className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
                  />
                  <input
                    type="text"
                    value={singleForm.salary}
                    onChange={(e) => setSingleForm((p) => ({ ...p, salary: e.target.value }))}
                    placeholder="薪资范围（选填，如：25-35K）"
                    className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
                  />
                </div>
                <textarea
                  rows={8}
                  value={singleForm.jd}
                  onChange={(e) => setSingleForm((p) => ({ ...p, jd: e.target.value }))}
                  placeholder="粘贴完整岗位 JD（职责描述 + 任职要求），点击下方按钮直接进入 C 区让 AI 浏览 A 库为您定制整份简历…"
                  className="w-full rounded-md border border-border bg-background p-3 text-xs leading-5 text-foreground"
                />
                <div className="flex justify-end gap-2 pt-1">
                  <Button size="sm" variant="ghost" onClick={() => setShowPasteModal(false)}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    disabled={busyKey === 'quick-tailor' || !singleForm.jd.trim()}
                    onClick={() => void submitSingleQuickTailor()}
                    className="bg-brand text-brand-foreground hover:bg-brand-hover"
                  >
                    {busyKey === 'quick-tailor' ? '创建中…' : '✨ 立即去 AI 定制这份简历 →'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">来源平台：</span>
                  <select
                    value={bulkPlatform}
                    onChange={(e) => setBulkPlatform(e.target.value)}
                    className="h-8 rounded border border-border bg-background px-2 text-xs text-foreground"
                  >
                    <option value="boss">BOSS直聘</option>
                    <option value="liepin">猎聘</option>
                    <option value="manual">其他渠道</option>
                  </select>
                </div>
                <textarea
                  rows={9}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder="粘贴多个岗位的文本块（空行分隔）或 JSON 数组…"
                  className="w-full rounded-md border border-border bg-background p-3 text-xs leading-5 text-foreground"
                />
                <div className="flex justify-end gap-2 pt-1">
                  <Button size="sm" variant="ghost" onClick={() => setShowPasteModal(false)}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    disabled={busyKey === 'bulk-import' || !bulkText.trim()}
                    onClick={() => void submitBulkImport()}
                    className="bg-brand text-brand-foreground hover:bg-brand-hover"
                  >
                    {busyKey === 'bulk-import' ? '导入中…' : '批量导入岗位池'}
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
