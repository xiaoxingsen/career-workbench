'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ExternalLink, FolderOpen, Pencil, Plus, Sparkles, Upload } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { del, hasModel, modelHeaders, patch, post, put, request } from '@/lib/career/client';
import type { DiscoveredJobView, DiscoveryListResponse } from '@/lib/career/discovery-types';
import type {
  CareerProfileSaveResult,
  CareerProfileView,
  MatchLensView,
} from '@/lib/career/matching/types';
import {
  MATERIAL_POSITIONING_META,
  MATERIAL_STATUS_META,
  type MaterialPositioning,
  type MaterialRecommendation,
  type MaterialsListResponse,
  type MaterialStatus,
  type ReferenceMaterialView,
  type TargetDirectionView,
} from '@/lib/career/materials-types';
import { CareerProfileDrawer } from './career-profile-drawer';
import { MaterialDetailDrawer } from './material-detail-drawer';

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

const TRACK_OPTIONS = ['', 'AI产品', '具身智能', 'B端软件', 'C端软件', '硬件产品', '通用产品方法论'];
const BASE_DIR_STORAGE_KEY = 'career_materials_base_dir';

function splitCommaTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

/** Formats binding selector option value cleanly: `job:<id>` | `discovered:<id>` | `` */
function parseJobBinding(val: string): { jobId?: string; discoveredJobId?: string } {
  if (val.startsWith('job:')) return { jobId: val.slice(4) };
  if (val.startsWith('discovered:')) return { discoveredJobId: val.slice(11) };
  return {};
}

export function MaterialsPage() {
  const [directions, setDirections] = useState<TargetDirectionView[]>([]);
  const [activeDirectionId, setActiveDirectionId] = useState<string>('');
  const [profile, setProfile] = useState<CareerProfileView | null>(null);
  const [lenses, setLenses] = useState<MatchLensView[]>([]);
  const [showProfileDrawer, setShowProfileDrawer] = useState(false);

  const [jobs, setJobs] = useState<GrowthJobOption[]>([]);
  const [discoveredShortlisted, setDiscoveredShortlisted] = useState<DiscoveredJobView[]>([]);
  const [drafts, setDrafts] = useState<GrowthDraftOption[]>([]);
  const [selectedBinding, setSelectedBinding] = useState<string>('');

  const [recommendations, setRecommendations] = useState<MaterialRecommendation[]>([]);
  const [pool, setPool] = useState<MaterialsListResponse | null>(null);
  const [poolLoaded, setPoolLoaded] = useState(false);

  const [search, setSearch] = useState('');
  const [trackFilter, setTrackFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [offset, setOffset] = useState(0);

  // Import panel & base directory state
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importPath, setImportPath] = useState('');
  const [baseDir, setBaseDir] = useState('');
  const [hasDesktopFileApi, setHasDesktopFileApi] = useState(false);

  // New direction & inline edit existing direction
  const [showNewDirection, setShowNewDirection] = useState(false);
  const [newDirName, setNewDirName] = useState('');
  const [newDirKeywords, setNewDirKeywords] = useState('');
  const [newDirSkills, setNewDirSkills] = useState('');
  const [newDirPitch, setNewDirPitch] = useState('');

  const [editingDirection, setEditingDirection] = useState<TargetDirectionView | null>(null);
  const [editDirName, setEditDirName] = useState('');
  const [editDirKeywords, setEditDirKeywords] = useState('');
  const [editDirSkills, setEditDirSkills] = useState('');
  const [editDirPitch, setEditDirPitch] = useState('');

  // Manual material creation
  const [showManualMaterial, setShowManualMaterial] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualSummary, setManualSummary] = useState('');
  const [manualRelPath, setManualRelPath] = useState('');
  const [manualTracks, setManualTracks] = useState<string[]>(['AI产品']);

  // Detail Drawer + Internalize Modal
  const [detailMaterial, setDetailMaterial] = useState<ReferenceMaterialView | null>(null);
  const [detailMaterialId, setDetailMaterialId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const [internalizeTarget, setInternalizeTarget] = useState<ReferenceMaterialView | null>(null);
  const [intPositioning, setIntPositioning] = useState<Exclude<MaterialPositioning, 'unassigned'>>('domain_study');
  const [intSection, setIntSection] = useState<'项目经历' | '工作经历' | '专业技能'>('项目经历');
  const [intGroup, setIntGroup] = useState('');
  const [intText, setIntText] = useState('');
  const [intDelivery, setIntDelivery] = useState<'prototype' | 'pilot' | 'live'>('prototype');
  const [intDraftIds, setIntDraftIds] = useState<string[]>([]);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const initialQueryHandledRef = useRef(false);
  const pendingDirParamRef = useRef<string | null>(null);

  const primaryKey = profile?.stored.primaryDirectionKey ?? '';
  const secondaryKeys = useMemo(
    () => new Set(profile?.stored.secondaryDirectionKeys ?? []),
    [profile?.stored.secondaryDirectionKeys],
  );

  const activeDirection = useMemo(
    () =>
      directions.find((d) => d.id === activeDirectionId) ??
      directions.find((d) => d.key === primaryKey) ??
      directions.find((d) => d.confirmed) ??
      directions[0] ??
      null,
    [directions, activeDirectionId, primaryKey],
  );

  const loadContextData = useCallback(async () => {
    try {
      const [dirRes, profileRes, lensRes, growthRes, discRes] = await Promise.all([
        request<{ directions: TargetDirectionView[] }>('/api/career/directions'),
        request<CareerProfileView>('/api/career/profile'),
        request<{ lenses: MatchLensView[] }>('/api/career/lenses'),
        request<{ jobs: GrowthJobOption[]; drafts: GrowthDraftOption[] }>(
          '/api/career/growth?includeDiscovered=0',
        ),
        request<DiscoveryListResponse>('/api/career/discovery?status=shortlisted').catch(
          () => null,
        ),
      ]);
      setDirections(dirRes.directions);
      setProfile(profileRes);
      setLenses(lensRes.lenses ?? []);
      setJobs(growthRes.jobs);
      setDrafts(growthRes.drafts);
      setDiscoveredShortlisted(discRes?.items ?? []);

      const profilePrimary = profileRes?.stored.primaryDirectionKey;
      const requestedDir = pendingDirParamRef.current;
      pendingDirParamRef.current = null;

      setActiveDirectionId((prev) => {
        if (requestedDir) {
          const hit = dirRes.directions.find(
            (d) => d.key === requestedDir || d.id === requestedDir,
          );
          if (hit) return hit.id;
        }
        if (prev && dirRes.directions.some((d) => d.id === prev)) return prev;
        if (profilePrimary) {
          const hit = dirRes.directions.find((d) => d.key === profilePrimary);
          if (hit) return hit.id;
        }
        return (
          dirRes.directions.find((d) => d.confirmed)?.id ??
          dirRes.directions[0]?.id ??
          ''
        );
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载求职方向与上下文失败');
    }
  }, []);

  const loadPool = useCallback(
    async (nextOffset = offset) => {
      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set('search', search.trim());
        if (trackFilter) params.set('track', trackFilter);
        if (sourceFilter) params.set('sourceGroup', sourceFilter);
        if (statusFilter) params.set('status', statusFilter);
        params.set('limit', '24');
        params.set('offset', String(nextOffset));
        const res = await request<MaterialsListResponse>(
          `/api/career/materials?${params.toString()}`,
        );
        setPool(res);
        setPoolLoaded(true);
      } catch (err) {
        setPoolLoaded(true);
        setError(err instanceof Error ? err.message : '加载参考素材池失败');
      }
    },
    [search, trackFilter, sourceFilter, statusFilter, offset],
  );

  const loadRecommendations = useCallback(async (dirId: string, binding: string) => {
    if (!dirId && !binding) return;
    try {
      const params = new URLSearchParams();
      if (dirId) params.set('directionId', dirId);
      const { jobId, discoveredJobId } = parseJobBinding(binding);
      if (jobId) params.set('jobId', jobId);
      if (discoveredJobId) params.set('discoveredJobId', discoveredJobId);
      params.set('limit', '12');
      const res = await request<{ recommendations: MaterialRecommendation[] }>(
        `/api/career/materials/recommend?${params.toString()}`,
      );
      setRecommendations(res.recommendations);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成推荐列表失败');
    }
  }, []);

  // Read desktop baseDir + URL query params (?mat=...&internalize=1&jobId=...&discoveredJobId=...&dir=...)
  useEffect(() => {
    const jadeApi = typeof window !== 'undefined' ? window.jade : undefined;
    setHasDesktopFileApi(Boolean(jadeApi?.openMaterialFile));
    const stored =
      typeof window !== 'undefined' ? window.localStorage.getItem(BASE_DIR_STORAGE_KEY) ?? '' : '';
    if (stored) setBaseDir(stored);
    if (jadeApi?.getSettings) {
      void jadeApi
        .getSettings()
        .then((s) => {
          const dir =
            s && typeof s === 'object' && 'materialsBaseDir' in s && typeof s.materialsBaseDir === 'string'
              ? s.materialsBaseDir
              : '';
          if (dir) setBaseDir(dir);
        })
        .catch(() => {});
    }

    if (initialQueryHandledRef.current || typeof window === 'undefined') return;
    initialQueryHandledRef.current = true;
    const sp = new URLSearchParams(window.location.search);
    const dir = sp.get('dir');
    const jobIdParam = sp.get('jobId');
    const discIdParam = sp.get('discoveredJobId');
    const matId = sp.get('mat');
    const openInt = sp.get('internalize') === '1';

    if (dir) pendingDirParamRef.current = dir;
    if (jobIdParam) setSelectedBinding(`job:${jobIdParam}`);
    else if (discIdParam) setSelectedBinding(`discovered:${discIdParam}`);

    if (matId) {
      void request<ReferenceMaterialView>(`/api/career/materials/${encodeURIComponent(matId)}`)
        .then((mat) => {
          setDetailMaterial(mat);
          setDetailMaterialId(mat.id);
          setDetailOpen(true);
          if (openInt) {
            openInternalizeDialog(mat);
          }
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    void loadContextData();
  }, [loadContextData]);

  useEffect(() => {
    void loadPool(offset);
  }, [loadPool, offset]);

  useEffect(() => {
    if (activeDirectionId || selectedBinding) {
      void loadRecommendations(activeDirectionId, selectedBinding);
    }
  }, [activeDirectionId, selectedBinding, loadRecommendations]);

  async function persistBaseDir(nextDir: string) {
    setBaseDir(nextDir);
    try {
      window.localStorage.setItem(BASE_DIR_STORAGE_KEY, nextDir);
    } catch {}
    if (window.jade?.patchSettings) {
      await window.jade.patchSettings({ materialsBaseDir: nextDir }).catch(() => {});
    }
  }

  async function pickBaseDirectory() {
    const pick = window.jade?.pickDirectory;
    if (!pick) return;
    const res = await pick();
    if (res?.path) {
      await persistBaseDir(res.path);
      setNotice(`已设置本机素材根目录：${res.path}`);
    }
  }

  async function setPrimaryDirection(dir: TargetDirectionView) {
    setBusyKey(`primary-${dir.id}`);
    setError(null);
    setNotice(null);
    try {
      const nextSecondary = (profile?.stored.secondaryDirectionKeys ?? []).filter(
        (k) => k !== dir.key,
      );
      await put<CareerProfileSaveResult>('/api/career/profile', {
        primaryDirectionKey: dir.key,
        secondaryDirectionKeys: nextSecondary,
        _cascade: { syncDirectionConfirm: true },
      });
      setActiveDirectionId(dir.id);
      await Promise.all([loadContextData(), loadRecommendations(dir.id, selectedBinding)]);
      setNotice(`已将「${dir.name}」设为主攻方向，并同步更新职业画像与岗位发现匹配排序。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '设置主攻方向失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleSecondaryDirection(dir: TargetDirectionView) {
    if (dir.key === primaryKey) return;
    setBusyKey(`sec-${dir.id}`);
    setError(null);
    setNotice(null);
    try {
      const current = profile?.stored.secondaryDirectionKeys ?? [];
      const exists = current.includes(dir.key);
      const nextSecondary = exists
        ? current.filter((k) => k !== dir.key)
        : [...current, dir.key];
      await put<CareerProfileSaveResult>('/api/career/profile', {
        secondaryDirectionKeys: nextSecondary,
        _cascade: { syncDirectionConfirm: false },
      });
      if (!exists && !dir.confirmed) {
        await patch(`/api/career/directions/${dir.id}`, { confirmed: true, enabled: true });
      }
      await loadContextData();
      setNotice(
        exists ? `已将「${dir.name}」移出次选方向` : `已将「${dir.name}」加入次选方向`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新次选方向失败');
    } finally {
      setBusyKey(null);
    }
  }

  function startEditDirection(dir: TargetDirectionView) {
    setEditingDirection(dir);
    setShowNewDirection(false);
    setEditDirName(dir.name);
    setEditDirKeywords(dir.focusKeywords.join('、'));
    setEditDirSkills(dir.prioritySkills.join('、'));
    setEditDirPitch(dir.pitchHint);
  }

  async function saveEditedDirection() {
    if (!editingDirection) return;
    setBusyKey(`edit-dir-${editingDirection.id}`);
    setError(null);
    setNotice(null);
    try {
      const saved = await patch<TargetDirectionView>(`/api/career/directions/${editingDirection.id}`, {
        ...(editingDirection.builtin ? {} : { name: editDirName.trim() || editingDirection.name }),
        focusKeywords: splitCommaTags(editDirKeywords),
        prioritySkills: splitCommaTags(editDirSkills),
        pitchHint: editDirPitch.trim(),
      });
      setEditingDirection(null);
      await Promise.all([loadContextData(), loadRecommendations(saved.id, selectedBinding)]);
      setNotice(`已更新方向「${saved.name}」的关键词与推荐重心`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存方向设置失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAddDirection() {
    if (!newDirName.trim()) return;
    setBusyKey('add-dir');
    setError(null);
    setNotice(null);
    try {
      const created = await post<TargetDirectionView>('/api/career/directions', {
        name: newDirName.trim(),
        focusKeywords: splitCommaTags(newDirKeywords),
        prioritySkills: splitCommaTags(newDirSkills),
        pitchHint: newDirPitch.trim(),
        confirmed: true,
        enabled: true,
      });
      setNewDirName('');
      setNewDirKeywords('');
      setNewDirSkills('');
      setNewDirPitch('');
      setShowNewDirection(false);
      setActiveDirectionId(created.id);
      await Promise.all([loadContextData(), loadRecommendations(created.id, selectedBinding)]);
      setNotice(`已新增自定义方向「${created.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增自定义方向失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteDirection(dir: TargetDirectionView) {
    setBusyKey(`del-dir-${dir.id}`);
    setError(null);
    try {
      await del(`/api/career/directions/${dir.id}`);
      if (editingDirection?.id === dir.id) setEditingDirection(null);
      await loadContextData();
      setNotice(`已删除自定义方向「${dir.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除方向失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleImportFromPath() {
    if (!importPath.trim()) return;
    setBusyKey('import-path');
    setError(null);
    setNotice(null);
    try {
      const res = await post<{
        imported: number;
        updated: number;
        skipped: number;
        total: number;
        inferredBaseDir?: string | null;
      }>('/api/career/materials/import', { filePath: importPath.trim() });
      if (res.inferredBaseDir) {
        await persistBaseDir(res.inferredBaseDir);
      }
      setShowImportPanel(false);
      setNotice(
        `素材索引导入完成：新增 ${res.imported} 条、更新 ${res.updated} 条、跳过重复 ${res.skipped} 条（共 ${res.total} 条，已隔离存放在独立素材池）。${res.inferredBaseDir ? ` 已自动识别原文件根目录：${res.inferredBaseDir}` : ''}`,
      );
      setOffset(0);
      await Promise.all([loadPool(0), loadRecommendations(activeDirectionId, selectedBinding)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入本地 JSON 索引失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUploadJson(file: File | null) {
    if (!file) return;
    setBusyKey('import-file');
    setError(null);
    setNotice(null);
    try {
      const parsed = JSON.parse(await file.text()) as { items?: unknown[] } | unknown[];
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
      if (items.length === 0) throw new Error('文件中未找到有效的素材数组');
      const res = await post<{ imported: number; updated: number; skipped: number; total: number }>(
        '/api/career/materials/import',
        { items },
      );
      setShowImportPanel(false);
      setNotice(`已导入文件 ${file.name}：新增 ${res.imported} 条、更新 ${res.updated} 条（共 ${res.total} 条）。`);
      setOffset(0);
      await Promise.all([loadPool(0), loadRecommendations(activeDirectionId, selectedBinding)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传解析 JSON 文件失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateManualMaterial() {
    if (!manualTitle.trim()) return;
    setBusyKey('add-mat');
    setError(null);
    try {
      await post('/api/career/materials', {
        title: manualTitle.trim(),
        summary: manualSummary.trim(),
        relPath: manualRelPath.trim(),
        pmTracks: manualTracks,
      });
      setManualTitle('');
      setManualSummary('');
      setManualRelPath('');
      setShowManualMaterial(false);
      setShowImportPanel(false);
      setNotice('已新增素材到独立参考池');
      await Promise.all([loadPool(0), loadRecommendations(activeDirectionId, selectedBinding)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增素材失败');
    } finally {
      setBusyKey(null);
    }
  }

  function resolveTargetJobIdsForLearn(): string[] {
    const parsed = parseJobBinding(selectedBinding);
    if (parsed.jobId) return [parsed.jobId];
    if (parsed.discoveredJobId) {
      const disc = discoveredShortlisted.find((d) => d.id === parsed.discoveredJobId);
      if (disc?.linkedJobId) return [disc.linkedJobId];
    }
    return [];
  }

  async function handleSendToLearn(material: ReferenceMaterialView) {
    setBusyKey(`learn-${material.id}`);
    setError(null);
    setNotice(null);
    try {
      const useAi = hasModel();
      const res = await post<{ skillName: string; skillId: string }>(
        `/api/career/materials/${material.id}/learn`,
        {
          targetJobIds: resolveTargetJobIdsForLearn(),
          directionName: activeDirection?.name,
          generatePlan: useAi,
        },
        useAi ? modelHeaders() : undefined,
      );
      setNotice(
        `已将「${res.skillName}」送入「技能成长」${useAi ? '（已生成 AI 业务拆解与自测题）' : '（已生成三步业务拆解清单）'}。`,
      );
      await Promise.all([loadPool(offset), loadRecommendations(activeDirectionId, selectedBinding)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入技能学习失败');
    } finally {
      setBusyKey(null);
    }
  }

  function openDetail(material: ReferenceMaterialView) {
    setDetailMaterial(material);
    setDetailMaterialId(material.id);
    setDetailOpen(true);
  }

  function handleMaterialUpdated(updated: ReferenceMaterialView) {
    setDetailMaterial(updated);
    setPool((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
          }
        : prev,
    );
    setRecommendations((prev) =>
      prev.map((rec) =>
        rec.material.id === updated.id ? { ...rec, material: updated } : rec,
      ),
    );
  }

  function openInternalizeDialog(material: ReferenceMaterialView) {
    setInternalizeTarget(material);
    const defaultPos =
      material.positioning && material.positioning !== 'unassigned'
        ? material.positioning
        : 'domain_study';
    setIntPositioning(defaultPos);
    const meta = MATERIAL_POSITIONING_META[defaultPos];
    setIntSection(meta.defaultSection);
    setIntDelivery(meta.defaultDelivery);
    setIntGroup(`${material.title.slice(0, 28)}（${meta.label}）`);
    setIntText(material.learningNotes || material.summary || '');
    const parsed = parseJobBinding(selectedBinding);
    const jobIdForDraft =
      parsed.jobId ??
      discoveredShortlisted.find((d) => d.id === parsed.discoveredJobId)?.linkedJobId ??
      undefined;
    const matchingDraft = jobIdForDraft
      ? drafts.find((d) => d.jobId === jobIdForDraft)?.id
      : undefined;
    setIntDraftIds(matchingDraft ? [matchingDraft] : []);
  }

  async function submitInternalize() {
    if (!internalizeTarget || !intText.trim()) return;
    setBusyKey('internalize');
    setError(null);
    setNotice(null);
    try {
      const res = await post<{
        masterRevision: number;
        applyResults: Array<{ draftId: string; proposalCount: number }>;
      }>(
        `/api/career/materials/${internalizeTarget.id}/internalize`,
        {
          text: intText.trim(),
          positioning: intPositioning,
          section: intSection,
          group: intGroup.trim() || undefined,
          delivery: intDelivery,
          applyDraftIds: intDraftIds,
        },
        intDraftIds.length > 0 && hasModel() ? modelHeaders() : undefined,
      );
      const proposalTotal = res.applyResults.reduce((acc, r) => acc + r.proposalCount, 0);
      setNotice(
        res.applyResults.length > 0
          ? `已写入母简历第 v${res.masterRevision} 版并标记为「已掌握」，同时向 ${res.applyResults.length} 份岗位草稿生成 ${proposalTotal} 条二次优化建议卡片！`
          : `已写入母简历第 v${res.masterRevision} 版并标记为「已掌握」。`,
      );
      setInternalizeTarget(null);
      await Promise.all([loadPool(offset), loadRecommendations(activeDirectionId, selectedBinding)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '转化入稿失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function updateStatus(material: ReferenceMaterialView, status: MaterialStatus) {
    setBusyKey(`st-${material.id}`);
    setError(null);
    try {
      await patch(`/api/career/materials/${material.id}`, { status });
      await Promise.all([loadPool(offset), loadRecommendations(activeDirectionId, selectedBinding)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  const totalPool = pool?.stats.total ?? 0;
  const isEmptyPool = poolLoaded && totalPool === 0;
  const sourceNames = Object.keys(pool?.stats.bySource ?? {});
  const pageCount = Math.max(1, Math.ceil((pool?.total ?? 0) / 24));
  const currentPage = Math.floor(offset / 24) + 1;

  const renderImportSection = (asHeroOnboarding: boolean) => (
    <section
      className={
        asHeroOnboarding
          ? 'space-y-3 rounded-xl border-2 border-dashed border-brand/50 bg-brand-muted/20 p-5 text-card-foreground'
          : 'space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs'
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            {asHeroOnboarding
              ? '第一步：先导入你的公司/行业参考素材库（推荐）'
              : '导入或补充参考素材（物理隔离 · 不自动修改母简历）'}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            导入本地 JSON 索引（如 company_materials_index.json）或手工录入典型案例；所有资料严格隔离存放在独立素材池，只有你主动「转化入稿」才会进入母简历。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent">
            <Upload className="h-3.5 w-3.5" />
            上传 JSON 索引
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                e.target.value = '';
                void handleUploadJson(file);
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => setShowManualMaterial((v) => !v)}
            className="rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
          >
            {showManualMaterial ? '收起手工录入' : '+ 手工录入单条'}
          </button>
          {hasDesktopFileApi && (
            <button
              type="button"
              onClick={() => void pickBaseDirectory()}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              title={baseDir || '设置本机打开原文件的根目录'}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {baseDir ? '已设根目录（可更换）' : '设置素材根目录'}
            </button>
          )}
          {!asHeroOnboarding && (
            <button
              type="button"
              onClick={() => setShowImportPanel(false)}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-background/80 p-2.5 border border-border/60">
        <input
          type="text"
          value={importPath}
          onChange={(e) => setImportPath(e.target.value)}
          placeholder="粘贴本地 JSON 索引完整路径（例如：...\company_materials_index.json）"
          className="min-w-[260px] flex-1 rounded border border-border bg-background px-3 py-1.5 text-xs text-foreground"
        />
        <button
          type="button"
          disabled={busyKey === 'import-path' || !importPath.trim()}
          onClick={() => void handleImportFromPath()}
          className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
        >
          {busyKey === 'import-path' ? '导入中...' : '一键导入本地索引'}
        </button>
      </div>

      {baseDir && (
        <div className="text-[11px] text-muted-foreground">
          当前原文件根目录：<span className="font-mono text-foreground">{baseDir}</span>
        </div>
      )}

      {showManualMaterial && (
        <div className="space-y-2 rounded-lg border border-dashed border-border bg-muted/40 p-3">
          <input
            type="text"
            value={manualTitle}
            onChange={(e) => setManualTitle(e.target.value)}
            placeholder="素材标题（例如：某跨系统对账与异常闭环方案 / 某自动化设备选型评估）"
            className="w-full rounded border border-border bg-background px-3 py-1.5 text-sm text-foreground"
          />
          <textarea
            value={manualSummary}
            onChange={(e) => setManualSummary(e.target.value)}
            rows={3}
            placeholder="核心业务背景、规则要点与可借鉴结论（建议做脱敏表述）"
            className="w-full rounded border border-border bg-background px-3 py-1.5 text-xs text-foreground"
          />
          <input
            type="text"
            value={manualRelPath}
            onChange={(e) => setManualRelPath(e.target.value)}
            placeholder="本地文件相对/绝对路径（可选，便于桌面端一键打开原文）"
            className="w-full rounded border border-border bg-background px-3 py-1.5 text-xs text-foreground"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-muted-foreground">适用方向：</span>
              {['AI产品', '具身智能', 'B端软件', 'C端软件', '硬件产品'].map((track) => (
                <label key={track} className="inline-flex items-center gap-1 text-foreground">
                  <input
                    type="checkbox"
                    checked={manualTracks.includes(track)}
                    onChange={(e) =>
                      setManualTracks((prev) =>
                        e.target.checked ? [...prev, track] : prev.filter((t) => t !== track),
                      )
                    }
                  />
                  <span>{track}</span>
                </label>
              ))}
            </div>
            <button
              type="button"
              disabled={busyKey === 'add-mat' || !manualTitle.trim()}
              onClick={() => void handleCreateManualMaterial()}
              className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
            >
              保存到素材池
            </button>
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">求职方向与公司素材池</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            个人真实经历（母简历）与公司/行业资料严格隔离：先统一确认主攻/次选方向或绑定目标/已收藏岗位，再拆解推荐素材并查看原文，学透后再转化入稿。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isEmptyPool && (
            <button
              type="button"
              onClick={() => setShowImportPanel((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              {showImportPanel ? '收起导入面板' : '导入素材'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowProfileDrawer(true)}
            className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
          >
            编辑职业画像
          </button>
          <Link
            href="/career/growth"
            className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-foreground hover:bg-accent"
          >
            技能成长 →
          </Link>
          <Link
            href="/career/master"
            className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-foreground hover:bg-accent"
          >
            母简历库 →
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

      {/* Empty pool onboarding OR top toggleable import drawer */}
      {isEmptyPool && renderImportSection(true)}
      {!isEmptyPool && showImportPanel && renderImportSection(false)}

      {/* Step 1: Career Profile Sync + Target Directions */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {isEmptyPool ? '第二步' : '第一步'}：确认主攻 / 次选求职方向（与职业画像双向联动）
            </h2>
            <p className="text-xs text-muted-foreground">
              这里的「主攻」「次选」直接与全工作台职业画像同步，决定「岗位发现」打分排序与下方公司素材推荐焦点；每个方向都支持自定义关键词。
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingDirection(null);
              setShowNewDirection((v) => !v);
            }}
            className="rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
          >
            {showNewDirection ? '收起新增' : '+ 新增自定义方向'}
          </button>
        </div>

        {/* Career profile live context strip */}
        {profile && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/50 px-3 py-2 text-xs dark:border-indigo-900/70 dark:bg-indigo-950/30">
            <div className="flex flex-wrap items-center gap-2 text-foreground">
              <span className="font-medium text-indigo-900 dark:text-indigo-200">当前职业画像：</span>
              <span>{profile.stored.headline || '未命名定位'}</span>
              {profile.stored.preferredCities.length > 0 && (
                <span className="text-muted-foreground">
                  · 期望城市 {profile.stored.preferredCities.join('/')}
                </span>
              )}
              {profile.stored.targetSalaryMinK > 0 && (
                <span className="text-muted-foreground">
                  · 薪资底线 {profile.stored.targetSalaryMinK}K
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowProfileDrawer(true)}
              className="text-xs font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300"
            >
              调整城市/薪资/主攻方向 →
            </button>
          </div>
        )}

        {showNewDirection && (
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-dashed border-border bg-muted/40 p-3 md:grid-cols-2">
            <input
              type="text"
              value={newDirName}
              onChange={(e) => setNewDirName(e.target.value)}
              placeholder="方向名称（如：智能座舱产品经理 / 供应链算法PM）"
              className="rounded border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            />
            <input
              type="text"
              value={newDirKeywords}
              onChange={(e) => setNewDirKeywords(e.target.value)}
              placeholder="关键词（逗号分隔，如：座舱,语音,车控,多模态）"
              className="rounded border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            />
            <input
              type="text"
              value={newDirSkills}
              onChange={(e) => setNewDirSkills(e.target.value)}
              placeholder="优先补齐技能（逗号分隔）"
              className="rounded border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            />
            <input
              type="text"
              value={newDirPitch}
              onChange={(e) => setNewDirPitch(e.target.value)}
              placeholder="该方向简历改写重心提示"
              className="rounded border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            />
            <div className="flex justify-end md:col-span-2">
              <button
                type="button"
                disabled={busyKey === 'add-dir' || !newDirName.trim()}
                onClick={() => void handleAddDirection()}
                className="rounded-lg bg-brand px-4 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'add-dir' ? '保存中...' : '保存并设为聚焦方向'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3 lg:grid-cols-5">
          {directions.map((dir) => {
            const isSelected = activeDirection?.id === dir.id;
            const isPrimary = dir.key === primaryKey;
            const isSecondary = !isPrimary && secondaryKeys.has(dir.key);
            return (
              <div
                key={dir.id}
                onClick={() => setActiveDirectionId(dir.id)}
                className={`flex cursor-pointer flex-col justify-between rounded-lg border p-3 transition-colors ${
                  isSelected
                    ? 'border-brand bg-accent/50 ring-1 ring-brand'
                    : 'border-border bg-background hover:border-foreground/30'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="text-sm font-medium text-foreground">{dir.name}</div>
                    <div className="flex shrink-0 items-center gap-1">
                      {isPrimary ? (
                        <span className="rounded bg-brand px-1.5 py-0.5 text-[10px] font-medium text-brand-foreground">
                          主攻方向
                        </span>
                      ) : isSecondary ? (
                        <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200">
                          次选
                        </span>
                      ) : dir.confirmed ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          已关注
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {dir.focusKeywords.slice(0, 4).map((kw) => (
                      <span
                        key={kw}
                        className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-2">
                  <div className="flex items-center gap-2">
                    {!isPrimary && (
                      <button
                        type="button"
                        disabled={busyKey === `primary-${dir.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void setPrimaryDirection(dir);
                        }}
                        className="text-[11px] font-medium text-brand hover:underline"
                      >
                        设为主攻
                      </button>
                    )}
                    {!isPrimary && (
                      <button
                        type="button"
                        disabled={busyKey === `sec-${dir.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleSecondaryDirection(dir);
                        }}
                        className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                      >
                        {isSecondary ? '移出次选' : '设为次选'}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startEditDirection(dir);
                      }}
                      title="编辑方向关键词与优先技能"
                      className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                    >
                      <Pencil className="h-3 w-3" />
                      编辑
                    </button>
                    {!dir.builtin && (
                      <button
                        type="button"
                        disabled={busyKey === `del-dir-${dir.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteDirection(dir);
                        }}
                        className="text-[11px] text-rose-600 hover:underline dark:text-rose-400"
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Inline Edit Direction Keywords / Priority Skills */}
        {editingDirection && (
          <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 text-xs dark:border-indigo-900 dark:bg-indigo-950/25">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">
                编辑方向规则：{editingDirection.name}
                {editingDirection.builtin ? '（内置方向支持调优关键词与改写重心）' : ''}
              </span>
              <button
                type="button"
                onClick={() => setEditingDirection(null)}
                className="text-muted-foreground hover:text-foreground"
              >
                取消
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {!editingDirection.builtin && (
                <label className="space-y-1">
                  <span className="text-muted-foreground">方向名称</span>
                  <input
                    type="text"
                    value={editDirName}
                    onChange={(e) => setEditDirName(e.target.value)}
                    className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  />
                </label>
              )}
              <label className="space-y-1">
                <span className="text-muted-foreground">方向关键词（逗号/顿号分隔，影响素材推荐与岗位匹配）</span>
                <input
                  type="text"
                  value={editDirKeywords}
                  onChange={(e) => setEditDirKeywords(e.target.value)}
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
              </label>
              <label className="space-y-1">
                <span className="text-muted-foreground">优先补齐技能（逗号/顿号分隔）</span>
                <input
                  type="text"
                  value={editDirSkills}
                  onChange={(e) => setEditDirSkills(e.target.value)}
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
              </label>
              <label className={`space-y-1 ${editingDirection.builtin ? 'md:col-span-2' : ''}`}>
                <span className="text-muted-foreground">该方向简历改写重心提示</span>
                <input
                  type="text"
                  value={editDirPitch}
                  onChange={(e) => setEditDirPitch(e.target.value)}
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingDirection(null)}
                className="rounded border border-border bg-background px-3 py-1 text-xs text-foreground hover:bg-accent"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === `edit-dir-${editingDirection.id}`}
                onClick={() => void saveEditedDirection()}
                className="rounded bg-brand px-3.5 py-1 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === `edit-dir-${editingDirection.id}` ? '保存中...' : '保存方向修改'}
              </button>
            </div>
          </div>
        )}

        {activeDirection && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            <div>
              <span className="font-medium text-foreground">当前推荐焦点：{activeDirection.name}</span>
              {activeDirection.pitchHint && <span className="ml-2">· {activeDirection.pitchHint}</span>}
            </div>
            {activeDirection.prioritySkills.length > 0 && (
              <div className="text-[11px] text-muted-foreground">
                优先补齐：{activeDirection.prioritySkills.join(' / ')}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Step 2: Recommended Materials by Direction + Target/Discovered Job */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {isEmptyPool ? '第三步' : '第二步'}：按目标方向与绑定岗位推荐公司参考素材
            </h2>
            <p className="text-xs text-muted-foreground">
              点击卡片可查看完整摘要/笔记并一键打开本机原文件；送入「技能成长」拆解自测后，再「转化入稿」同步写入母简历。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="绑定目标岗位"
              value={selectedBinding}
              onChange={(e) => setSelectedBinding(e.target.value)}
              className="max-w-xs rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
            >
              <option value="">仅按方向推荐（不绑定具体岗位）</option>
              {jobs.length > 0 && (
                <optgroup label="岗位版本（正式目标岗位）">
                  {jobs.map((j) => (
                    <option key={`job-${j.jobId}`} value={`job:${j.jobId}`}>
                      {j.company} · {j.title}
                    </option>
                  ))}
                </optgroup>
              )}
              {discoveredShortlisted.length > 0 && (
                <optgroup label="岗位发现（已收藏岗位）">
                  {discoveredShortlisted.map((d) => (
                    <option key={`disc-${d.id}`} value={`discovered:${d.id}`}>
                      [收藏] {d.company} · {d.title}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button
              type="button"
              onClick={() => void loadRecommendations(activeDirectionId, selectedBinding)}
              className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              刷新推荐
            </button>
          </div>
        </div>

        {totalPool === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            导入上方公司/行业素材索引后，这里会自动匹配最贴合当前方向与岗位的参考案例。
          </div>
        ) : recommendations.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
            当前筛选条件下暂无强匹配推荐，可在下方素材池按关键词直接检索。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {recommendations.map((rec) => {
              const m = rec.material;
              const st = MATERIAL_STATUS_META[m.status];
              return (
                <div
                  key={m.id}
                  className="flex flex-col justify-between gap-2.5 rounded-lg border border-border bg-background p-3.5 transition hover:border-foreground/30"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => openDetail(m)}
                        className="text-left text-sm font-medium leading-snug text-foreground hover:text-brand hover:underline"
                      >
                        {m.title}
                      </button>
                      <span className="shrink-0 rounded bg-brand px-1.5 py-0.5 text-[11px] font-medium text-brand-foreground">
                        匹配 {rec.matchScore}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`rounded border px-1.5 py-0.5 ${st.badgeClass}`}>{st.label}</span>
                      <span className="text-muted-foreground">{m.sourceGroup}</span>
                      {m.materialDate && <span className="text-muted-foreground">· {m.materialDate}</span>}
                      {m.learningNotes.trim() && (
                        <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                          已记笔记
                        </span>
                      )}
                    </div>
                    <p className="mt-2 line-clamp-3 text-xs text-muted-foreground">
                      {m.summary || '（无独立摘要，点开详情查看归档路径并可直接打开原文件）'}
                    </p>
                    <div className="mt-2 rounded bg-amber-50/70 px-2 py-1 text-[11px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                      推荐理由：{rec.matchReasons.join('；')} ｜ {rec.suggestedFocus}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openDetail(m)}
                        className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-accent"
                      >
                        <BookOpen className="h-3 w-3" />
                        详情/原文
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `learn-${m.id}`}
                        onClick={() => void handleSendToLearn(m)}
                        className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
                      >
                        {hasModel() && <Sparkles className="h-3 w-3" />}
                        {busyKey === `learn-${m.id}` ? '生成中...' : '去学习'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openInternalizeDialog(m)}
                        className="rounded bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
                      >
                        转化入稿
                      </button>
                      {m.status === 'pool' && (
                        <button
                          type="button"
                          disabled={busyKey === `st-${m.id}`}
                          onClick={() => void updateStatus(m, 'shortlisted')}
                          className="rounded border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          备选
                        </button>
                      )}
                    </div>
                    {(m.linkedSkillId || m.linkedFactId) && (
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {m.linkedSkillId && (
                          <Link
                            href={`/career/growth?skill=${encodeURIComponent(m.linkedSkillId)}`}
                            className="inline-flex items-center gap-0.5 text-sky-700 underline hover:text-sky-900 dark:text-sky-300"
                          >
                            技能成长
                            <ExternalLink className="h-2.5 w-2.5" />
                          </Link>
                        )}
                        {m.linkedFactId && (
                          <Link
                            href={`/career/master?fact=${encodeURIComponent(m.linkedFactId)}`}
                            className="inline-flex items-center gap-0.5 text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300"
                          >
                            母简历条目
                            <ExternalLink className="h-2.5 w-2.5" />
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Step 3: Isolated Reference Materials Search & Pool */}
      <section className="space-y-4 rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              独立参考素材池全量检索（当前共 {totalPool} 条）
            </h2>
            <p className="text-xs text-muted-foreground">
              按方向、来源、状态、关键词检索全部隔离素材；点击任意素材可展开完整摘要、笔记并一键打开原文件。
            </p>
          </div>
          {!isEmptyPool && (
            <button
              type="button"
              onClick={() => setShowImportPanel((v) => !v)}
              className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              {showImportPanel ? '收起导入/录入' : '+ 补充导入或录入素材'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            placeholder="搜索标题 / 摘要 / 部门 / 业务域..."
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
          />
          <select
            value={trackFilter}
            onChange={(e) => {
              setTrackFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            {TRACK_OPTIONS.map((t) => (
              <option key={t || 'all'} value={t}>
                {t ? `方向：${t}` : '全部 PM 方向'}
              </option>
            ))}
          </select>
          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            <option value="">全部来源库</option>
            {sourceNames.map((s) => (
              <option key={s} value={s}>
                {s} ({pool?.stats.bySource[s] ?? 0})
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            <option value="">全部内化状态</option>
            {(Object.keys(MATERIAL_STATUS_META) as MaterialStatus[]).map((st) => (
              <option key={st} value={st}>
                {MATERIAL_STATUS_META[st].label} ({pool?.stats.byStatus[st] ?? 0})
              </option>
            ))}
          </select>
        </div>

        <div className="divide-y divide-border rounded-lg border border-border">
          {(pool?.items ?? []).length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              {totalPool === 0
                ? '参考素材池暂无记录，请先在页面上方导入公司/行业索引或手工新增一条素材。'
                : '当前筛选条件下无匹配素材'}
            </div>
          ) : (
            (pool?.items ?? []).map((m) => {
              const st = MATERIAL_STATUS_META[m.status];
              return (
                <div
                  key={m.id}
                  className="flex flex-col gap-2 p-3 transition hover:bg-muted/30 md:flex-row md:items-center md:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] ${st.badgeClass}`}>
                        {st.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => openDetail(m)}
                        className="text-left text-sm font-medium text-foreground hover:text-brand hover:underline"
                      >
                        {m.title}
                      </button>
                      <span className="text-[11px] text-muted-foreground">评分 {m.valueScore}</span>
                      {m.learningNotes.trim() && (
                        <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                          已记笔记
                        </span>
                      )}
                    </div>
                    {m.summary && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{m.summary}</p>
                    )}
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
                      <span>
                        {m.sourceGroup}
                        {m.category ? ` / ${m.category}` : ''}
                      </span>
                      {m.pmTracks.length > 0 && <span>· {m.pmTracks.join('、')}</span>}
                      {m.relPath && (
                        <span className="max-w-md truncate" title={m.relPath}>
                          · {m.relPath}
                        </span>
                      )}
                      {m.linkedSkillId && (
                        <Link
                          href={`/career/growth?skill=${encodeURIComponent(m.linkedSkillId)}`}
                          className="inline-flex items-center gap-0.5 text-sky-700 underline hover:text-sky-900 dark:text-sky-300"
                        >
                          技能成长
                          <ExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      )}
                      {m.linkedFactId && (
                        <Link
                          href={`/career/master?fact=${encodeURIComponent(m.linkedFactId)}`}
                          className="inline-flex items-center gap-0.5 text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300"
                        >
                          母简历条目
                          <ExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openDetail(m)}
                      className="rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                    >
                      查看详情
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `learn-${m.id}`}
                      onClick={() => void handleSendToLearn(m)}
                      className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs text-sky-800 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
                    >
                      {busyKey === `learn-${m.id}` ? '生成中...' : '去学习'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openInternalizeDialog(m)}
                      className="rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                    >
                      转化入稿
                    </button>
                    {m.status !== 'archived' && (
                      <button
                        type="button"
                        onClick={() => void updateStatus(m, 'archived')}
                        className="rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                      >
                        归档
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {pageCount > 1 && (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              共 {pool?.total ?? 0} 条命中 · 第 {currentPage} / {pageCount} 页
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={offset <= 0}
                onClick={() => setOffset((o) => Math.max(0, o - 24))}
                className="rounded border border-border px-2.5 py-1 text-foreground hover:bg-accent disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={offset + 24 >= (pool?.total ?? 0)}
                onClick={() => setOffset((o) => o + 24)}
                className="rounded border border-border px-2.5 py-1 text-foreground hover:bg-accent disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Material Detail Drawer */}
      <MaterialDetailDrawer
        open={detailOpen}
        material={detailMaterial}
        materialId={detailMaterialId}
        onClose={() => setDetailOpen(false)}
        onUpdated={handleMaterialUpdated}
        onSendToLearn={handleSendToLearn}
        onOpenInternalize={openInternalizeDialog}
      />

      {/* Shared Career Profile & Lenses Drawer */}
      <CareerProfileDrawer
        open={showProfileDrawer}
        onClose={() => setShowProfileDrawer(false)}
        profile={profile}
        lenses={lenses}
        onSaved={(result) => {
          setProfile(result);
          setNotice('已保存职业画像，主攻方向与推荐排序已同步更新。');
        }}
        onRefresh={async () => {
          await loadContextData();
          await loadRecommendations(activeDirectionId, selectedBinding);
        }}
      />

      {/* Internalize to Master + Linked Drafts Modal */}
      {internalizeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <div>
              <h3 className="text-base font-semibold text-foreground">内化转化并同步优化简历</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                素材：{internalizeTarget.title}
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-foreground">
                1. 选择该经历在简历中的真实定位（防止越界虚构）
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  Object.keys(MATERIAL_POSITIONING_META) as Array<
                    Exclude<MaterialPositioning, 'unassigned'>
                  >
                ).map((key) => {
                  const meta = MATERIAL_POSITIONING_META[key];
                  const active = intPositioning === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setIntPositioning(key);
                        setIntSection(meta.defaultSection);
                        setIntDelivery(meta.defaultDelivery);
                      }}
                      className={`rounded-lg border p-2.5 text-left ${
                        active
                          ? 'border-brand bg-accent/60'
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
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">写入板块</span>
                <select
                  value={intSection}
                  onChange={(e) =>
                    setIntSection(e.target.value as '项目经历' | '工作经历' | '专业技能')
                  }
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                >
                  <option value="项目经历">项目经历</option>
                  <option value="工作经历">工作经历</option>
                  <option value="专业技能">专业技能</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">交付阶段</span>
                <select
                  value={intDelivery}
                  onChange={(e) =>
                    setIntDelivery(e.target.value as 'prototype' | 'pilot' | 'live')
                  }
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                >
                  <option value="prototype">方案/原型/研究</option>
                  <option value="pilot">试点运行</option>
                  <option value="live">已正式上线</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">经历分组标题</span>
                <input
                  type="text"
                  value={intGroup}
                  onChange={(e) => setIntGroup(e.target.value)}
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                />
              </label>
            </div>

            <div className="space-y-1">
              <div className="text-xs font-medium text-foreground">
                2. 写出你消化并脱敏后的真实简历要点（将直接写入母简历并记为「已掌握」）
              </div>
              <textarea
                rows={4}
                value={intText}
                onChange={(e) => setIntText(e.target.value)}
                placeholder="请用事实语言写出问题拆解、你的方案/规则设计以及边界指标；非本人直接主导的上线项目请保留“专题拆解/方案规划”定位。"
                className="w-full rounded-lg border border-border bg-background p-2.5 text-xs text-foreground"
              />
            </div>

            {drafts.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  3. 叠加优化现有岗位草稿（可选：勾选后立即生成二次改写提案待审）
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                  {drafts.map((d) => (
                    <label key={d.id} className="flex items-center gap-2 text-xs text-foreground">
                      <input
                        type="checkbox"
                        checked={intDraftIds.includes(d.id)}
                        onChange={(e) =>
                          setIntDraftIds((prev) =>
                            e.target.checked
                              ? [...prev, d.id]
                              : prev.filter((id) => id !== d.id),
                          )
                        }
                      />
                      <span>
                        {d.company} · {d.jobTitle}（v{d.version}）
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-border pt-2">
              <button
                type="button"
                onClick={() => setInternalizeTarget(null)}
                className="rounded-lg border border-border bg-background px-3.5 py-1.5 text-xs text-foreground hover:bg-accent"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === 'internalize' || !intText.trim()}
                onClick={() => void submitInternalize()}
                className="rounded-lg bg-brand px-4 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busyKey === 'internalize' ? '保存与优化中...' : '确认写入母简历并保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
