'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from '@/i18n/routing';
import { del, hasModel, modelHeaders, patch, post, request } from '@/lib/career/client';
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

function splitCommaTags(raw: string): string[] {
  return raw
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function MaterialsPage() {
  const [directions, setDirections] = useState<TargetDirectionView[]>([]);
  const [activeDirectionId, setActiveDirectionId] = useState<string>('');
  const [jobs, setJobs] = useState<GrowthJobOption[]>([]);
  const [drafts, setDrafts] = useState<GrowthDraftOption[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>('');

  const [recommendations, setRecommendations] = useState<MaterialRecommendation[]>([]);
  const [pool, setPool] = useState<MaterialsListResponse | null>(null);

  const [search, setSearch] = useState('');
  const [trackFilter, setTrackFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [offset, setOffset] = useState(0);

  const [importPath, setImportPath] = useState('');
  const [showNewDirection, setShowNewDirection] = useState(false);
  const [newDirName, setNewDirName] = useState('');
  const [newDirKeywords, setNewDirKeywords] = useState('');
  const [newDirSkills, setNewDirSkills] = useState('');
  const [newDirPitch, setNewDirPitch] = useState('');

  const [showManualMaterial, setShowManualMaterial] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualSummary, setManualSummary] = useState('');
  const [manualTracks, setManualTracks] = useState<string[]>(['AI产品']);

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

  const activeDirection = useMemo(
    () => directions.find((d) => d.id === activeDirectionId) ?? directions.find((d) => d.confirmed) ?? directions[0] ?? null,
    [directions, activeDirectionId],
  );

  const loadDirectionsAndJobs = useCallback(async () => {
    try {
      const [dirRes, growthRes] = await Promise.all([
        request<{ directions: TargetDirectionView[] }>('/api/career/directions'),
        request<{ jobs: GrowthJobOption[]; drafts: GrowthDraftOption[] }>('/api/career/growth?includeDiscovered=0'),
      ]);
      setDirections(dirRes.directions);
      setJobs(growthRes.jobs);
      setDrafts(growthRes.drafts);
      setActiveDirectionId((prev) => {
        if (prev && dirRes.directions.some((d) => d.id === prev)) return prev;
        return dirRes.directions.find((d) => d.confirmed)?.id ?? dirRes.directions[0]?.id ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载求职方向失败');
    }
  }, []);

  const loadPool = useCallback(async (nextOffset = offset) => {
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (trackFilter) params.set('track', trackFilter);
      if (sourceFilter) params.set('sourceGroup', sourceFilter);
      if (statusFilter) params.set('status', statusFilter);
      params.set('limit', '24');
      params.set('offset', String(nextOffset));
      const res = await request<MaterialsListResponse>(`/api/career/materials?${params.toString()}`);
      setPool(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载参考素材池失败');
    }
  }, [search, trackFilter, sourceFilter, statusFilter, offset]);

  const loadRecommendations = useCallback(async (dirId: string, jobId: string) => {
    if (!dirId && !jobId) return;
    try {
      const params = new URLSearchParams();
      if (dirId) params.set('directionId', dirId);
      if (jobId) params.set('jobId', jobId);
      params.set('limit', '12');
      const res = await request<{ recommendations: MaterialRecommendation[] }>(
        `/api/career/materials/recommend?${params.toString()}`,
      );
      setRecommendations(res.recommendations);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成推荐列表失败');
    }
  }, []);

  useEffect(() => {
    void loadDirectionsAndJobs();
  }, [loadDirectionsAndJobs]);

  useEffect(() => {
    void loadPool(offset);
  }, [loadPool, offset]);

  useEffect(() => {
    if (activeDirectionId || selectedJobId) {
      void loadRecommendations(activeDirectionId, selectedJobId);
    }
  }, [activeDirectionId, selectedJobId, loadRecommendations]);

  async function toggleDirectionConfirmed(dir: TargetDirectionView) {
    setBusyKey(`dir-${dir.id}`);
    setError(null);
    try {
      await patch(`/api/career/directions/${dir.id}`, { confirmed: !dir.confirmed, enabled: true });
      setActiveDirectionId(dir.id);
      await loadDirectionsAndJobs();
      setNotice(!dir.confirmed ? `已确认主攻方向「${dir.name}」` : `已取消固定「${dir.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新求职方向失败');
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
      await loadDirectionsAndJobs();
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
      await loadDirectionsAndJobs();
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
      const res = await post<{ imported: number; updated: number; skipped: number; total: number }>(
        '/api/career/materials/import',
        { filePath: importPath.trim() },
      );
      setNotice(
        `素材索引导入完成：新增 ${res.imported} 条、更新 ${res.updated} 条、跳过重复 ${res.skipped} 条（当前共 ${res.total} 条，均保留在独立素材池中）。`,
      );
      setOffset(0);
      await Promise.all([loadPool(0), loadRecommendations(activeDirectionId, selectedJobId)]);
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
      setNotice(`已导入文件 ${file.name}：新增 ${res.imported} 条、更新 ${res.updated} 条（共 ${res.total} 条）。`);
      setOffset(0);
      await Promise.all([loadPool(0), loadRecommendations(activeDirectionId, selectedJobId)]);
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
        pmTracks: manualTracks,
      });
      setManualTitle('');
      setManualSummary('');
      setShowManualMaterial(false);
      setNotice('已新增素材到独立参考池');
      await Promise.all([loadPool(0), loadRecommendations(activeDirectionId, selectedJobId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增素材失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSendToLearn(material: ReferenceMaterialView, useAi: boolean) {
    setBusyKey(`learn-${material.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await post<{ skillName: string }>(
        `/api/career/materials/${material.id}/learn`,
        {
          targetJobIds: selectedJobId ? [selectedJobId] : [],
          directionName: activeDirection?.name,
          generatePlan: useAi,
        },
        useAi ? modelHeaders() : undefined,
      );
      setNotice(`已将「${res.skillName}」送入「技能成长」，附带三步业务拆解与面试自测题。`);
      await Promise.all([loadPool(offset), loadRecommendations(activeDirectionId, selectedJobId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入技能学习失败');
    } finally {
      setBusyKey(null);
    }
  }

  function openInternalizeDialog(material: ReferenceMaterialView) {
    setInternalizeTarget(material);
    const defaultPos =
      material.positioning && material.positioning !== 'unassigned' ? material.positioning : 'domain_study';
    setIntPositioning(defaultPos);
    const meta = MATERIAL_POSITIONING_META[defaultPos];
    setIntSection(meta.defaultSection);
    setIntDelivery(meta.defaultDelivery);
    setIntGroup(`${material.title.slice(0, 28)}（${meta.label}）`);
    setIntText(material.learningNotes || material.summary || '');
    const matchingDraft = selectedJobId ? drafts.find((d) => d.jobId === selectedJobId)?.id : undefined;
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
      await Promise.all([loadPool(offset), loadRecommendations(activeDirectionId, selectedJobId)]);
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
      await Promise.all([loadPool(offset), loadRecommendations(activeDirectionId, selectedJobId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  const totalPool = pool?.stats.total ?? 0;
  const sourceNames = Object.keys(pool?.stats.bySource ?? {});
  const pageCount = Math.max(1, Math.ceil((pool?.total ?? 0) / 24));
  const currentPage = Math.floor(offset / 24) + 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900">求职方向与公司素材池</h1>
          <p className="mt-1 text-sm text-zinc-500">
            个人真实经历（母简历）与公司/行业资料严格隔离：先选定求职方向或岗位 JD，按匹配度挑出参考案例送入「技能成长」拆解自测，学透核实后再转化为母简历条目并联动二次优化岗位稿。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/career/growth"
            className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50"
          >
            技能成长闭环 →
          </Link>
          <Link
            href="/career/master"
            className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50"
          >
            母简历库 →
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* 1. 求职方向（内置预设 + 自定义扩展） */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">第一步：确认求职目标方向（内置预设 + 可扩展自定义）</h2>
            <p className="text-xs text-zinc-500">
              点击任意方向切换推荐焦点；「已确认主攻」会优先影响素材与技能推荐排序。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowNewDirection((v) => !v)}
            className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100"
          >
            {showNewDirection ? '收起新增' : '+ 新增自定义方向'}
          </button>
        </div>

        {showNewDirection && (
          <div className="rounded-lg border border-dashed border-zinc-300 bg-zinc-50 p-3 grid grid-cols-1 gap-2 md:grid-cols-2">
            <input
              type="text"
              value={newDirName}
              onChange={(e) => setNewDirName(e.target.value)}
              placeholder="方向名称（如：智能座舱产品经理 / 供应链算法PM）"
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
            />
            <input
              type="text"
              value={newDirKeywords}
              onChange={(e) => setNewDirKeywords(e.target.value)}
              placeholder="关键词（逗号分隔，如：座舱,语音,车控,多模态）"
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
            />
            <input
              type="text"
              value={newDirSkills}
              onChange={(e) => setNewDirSkills(e.target.value)}
              placeholder="优先补齐技能（逗号分隔）"
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
            />
            <input
              type="text"
              value={newDirPitch}
              onChange={(e) => setNewDirPitch(e.target.value)}
              placeholder="该方向简历改写重心提示"
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
            />
            <div className="md:col-span-2 flex justify-end">
              <button
                type="button"
                disabled={busyKey === 'add-dir' || !newDirName.trim()}
                onClick={() => void handleAddDirection()}
                className="rounded-lg bg-zinc-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                {busyKey === 'add-dir' ? '保存中...' : '保存并设为聚焦方向'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3 lg:grid-cols-5">
          {directions.map((dir) => {
            const isSelected = activeDirection?.id === dir.id;
            return (
              <div
                key={dir.id}
                onClick={() => setActiveDirectionId(dir.id)}
                className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                  isSelected
                    ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900'
                    : 'border-zinc-200 bg-white hover:border-zinc-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-medium text-zinc-900">{dir.name}</div>
                  {dir.confirmed && (
                    <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                      已确认
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {dir.focusKeywords.slice(0, 4).map((kw) => (
                    <span key={kw} className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600">
                      {kw}
                    </span>
                  ))}
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 pt-2 border-t border-zinc-100">
                  <button
                    type="button"
                    disabled={busyKey === `dir-${dir.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleDirectionConfirmed(dir);
                    }}
                    className="text-[11px] font-medium text-zinc-700 hover:text-zinc-900 underline"
                  >
                    {dir.confirmed ? '取消固定' : '确认方向'}
                  </button>
                  {!dir.builtin && (
                    <button
                      type="button"
                      disabled={busyKey === `del-dir-${dir.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteDirection(dir);
                      }}
                      className="text-[11px] text-rose-600 hover:underline"
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {activeDirection && (
          <div className="rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-600 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-medium text-zinc-900">当前聚焦：{activeDirection.name}</span>
              {activeDirection.pitchHint && <span className="ml-2">· {activeDirection.pitchHint}</span>}
            </div>
            {activeDirection.prioritySkills.length > 0 && (
              <div className="text-[11px] text-zinc-500">
                优先补齐：{activeDirection.prioritySkills.join(' / ')}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 2. 按目标方向 + 岗位 JD 推荐精选素材 */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">第二步：按目标方向与岗位 JD 推荐最匹配的公司参考素材</h2>
            <p className="text-xs text-zinc-500">
              先点「加入技能学习」做业务拆解与自测；真正学透后，再点「已学透 · 转化入稿」同步写入母简历并触发岗位简历二次优化。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedJobId}
              onChange={(e) => setSelectedJobId(e.target.value)}
              className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-800 max-w-xs"
            >
              <option value="">仅按方向推荐（不绑定具体岗位）</option>
              {jobs.map((j) => (
                <option key={j.jobId} value={j.jobId}>
                  绑定岗位：{j.company} · {j.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadRecommendations(activeDirectionId, selectedJobId)}
              className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
            >
              刷新推荐
            </button>
          </div>
        </div>

        {totalPool === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500">
            参考素材池暂为空。请在下方导入本地 `company_materials_index.json`（全量 2,338 条）或手动添加公司/行业素材。
          </div>
        ) : recommendations.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-300 p-5 text-center text-sm text-zinc-500">
            当前筛选条件下暂无强匹配推荐，可在下方素材池按关键词直接检索。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {recommendations.map((rec) => {
              const m = rec.material;
              const st = MATERIAL_STATUS_META[m.status];
              return (
                <div key={m.id} className="rounded-lg border border-zinc-200 p-3.5 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-medium text-zinc-900 leading-snug">{m.title}</div>
                      <span className="shrink-0 rounded bg-zinc-900 px-1.5 py-0.5 text-[11px] font-medium text-white">
                        匹配 {rec.matchScore}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`rounded border px-1.5 py-0.5 ${st.badgeClass}`}>{st.label}</span>
                      <span className="text-zinc-500">{m.sourceGroup}</span>
                      {m.materialDate && <span className="text-zinc-400">· {m.materialDate}</span>}
                    </div>
                    <p className="mt-2 text-xs text-zinc-600 line-clamp-3">
                      {m.summary || '（无独立摘要，详见本地归档路径中的原文或附件）'}
                    </p>
                    <div className="mt-2 rounded bg-amber-50/70 px-2 py-1 text-[11px] text-amber-900">
                      推荐理由：{rec.matchReasons.join('；')} ｜ {rec.suggestedFocus}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-100">
                    <button
                      type="button"
                      disabled={busyKey === `learn-${m.id}`}
                      onClick={() => void handleSendToLearn(m, hasModel())}
                      className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                    >
                      {busyKey === `learn-${m.id}` ? '生成中...' : '加入技能学习'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openInternalizeDialog(m)}
                      className="rounded bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800"
                    >
                      已学透 · 转化入稿
                    </button>
                    {m.status === 'pool' && (
                      <button
                        type="button"
                        disabled={busyKey === `st-${m.id}`}
                        onClick={() => void updateStatus(m, 'shortlisted')}
                        className="rounded border border-zinc-200 px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50"
                      >
                        加入备选
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. 独立参考素材池管理与全量检索 */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">
              第三步：独立参考素材池管理（当前共 {totalPool} 条）
            </h2>
            <p className="text-xs text-zinc-500">
              导入全量索引后，可按方向、来源、关键词检索任何公司案例；此处资料不会自动进入母简历。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50">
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
              className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100"
            >
              {showManualMaterial ? '收起录入' : '+ 手工录入单条素材'}
            </button>
          </div>
        </div>

        {/* 本地索引路径一键导入 */}
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 p-2.5">
          <input
            type="text"
            value={importPath}
            onChange={(e) => setImportPath(e.target.value)}
            placeholder="本地 JSON 索引路径（例如：D:\materials\company_materials_index.json）"
            className="flex-1 min-w-[260px] rounded border border-zinc-300 bg-white px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={busyKey === 'import-path' || !importPath.trim()}
            onClick={() => void handleImportFromPath()}
            className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {busyKey === 'import-path' ? '导入中...' : '一键导入本地索引'}
          </button>
        </div>

        {showManualMaterial && (
          <div className="rounded-lg border border-dashed border-zinc-300 bg-zinc-50 p-3 space-y-2">
            <input
              type="text"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder="素材标题（例如：某跨系统对账与异常闭环方案 / 某自动化设备选型评估）"
              className="w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
            />
            <textarea
              value={manualSummary}
              onChange={(e) => setManualSummary(e.target.value)}
              rows={3}
              placeholder="核心业务背景、规则要点与可借鉴结论（建议做脱敏表述）"
              className="w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-xs"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-zinc-500">适用方向：</span>
                {['AI产品', '具身智能', 'B端软件', 'C端软件', '硬件产品'].map((track) => (
                  <label key={track} className="inline-flex items-center gap-1">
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
                className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                保存到素材池
              </button>
            </div>
          </div>
        )}

        {/* 筛选条 */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            placeholder="搜索标题 / 摘要 / 部门 / 业务域..."
            className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs"
          />
          <select
            value={trackFilter}
            onChange={(e) => {
              setTrackFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs bg-white"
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
            className="rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs bg-white"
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
            className="rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs bg-white"
          >
            <option value="">全部内化状态</option>
            {(Object.keys(MATERIAL_STATUS_META) as MaterialStatus[]).map((st) => (
              <option key={st} value={st}>
                {MATERIAL_STATUS_META[st].label} ({pool?.stats.byStatus[st] ?? 0})
              </option>
            ))}
          </select>
        </div>

        {/* 素材列表 */}
        <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-lg">
          {(pool?.items ?? []).length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500">当前筛选条件下无匹配素材</div>
          ) : (
            (pool?.items ?? []).map((m) => {
              const st = MATERIAL_STATUS_META[m.status];
              return (
                <div key={m.id} className="p-3 flex flex-col gap-1.5 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] ${st.badgeClass}`}>{st.label}</span>
                      <span className="text-sm font-medium text-zinc-900">{m.title}</span>
                      <span className="text-[11px] text-zinc-400">评分 {m.valueScore}</span>
                    </div>
                    {m.summary && <p className="mt-1 text-xs text-zinc-600 line-clamp-2">{m.summary}</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                      <span>{m.sourceGroup}{m.category ? ` / ${m.category}` : ''}</span>
                      {m.pmTracks.length > 0 && <span>· {m.pmTracks.join('、')}</span>}
                      {m.relPath && <span className="truncate max-w-md" title={m.relPath}>· {m.relPath}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyKey === `learn-${m.id}`}
                      onClick={() => void handleSendToLearn(m, false)}
                      className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs text-sky-800 hover:bg-sky-100"
                    >
                      去学习
                    </button>
                    <button
                      type="button"
                      onClick={() => openInternalizeDialog(m)}
                      className="rounded border border-zinc-300 bg-white px-2.5 py-1 text-xs text-zinc-800 hover:bg-zinc-50"
                    >
                      转化入稿
                    </button>
                    {m.status !== 'archived' && (
                      <button
                        type="button"
                        onClick={() => void updateStatus(m, 'archived')}
                        className="rounded px-2 py-1 text-xs text-zinc-400 hover:text-zinc-700"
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
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>
              共 {pool?.total ?? 0} 条命中 · 第 {currentPage} / {pageCount} 页
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={offset <= 0}
                onClick={() => setOffset((o) => Math.max(0, o - 24))}
                className="rounded border border-zinc-200 px-2.5 py-1 hover:bg-zinc-50 disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={offset + 24 >= (pool?.total ?? 0)}
                onClick={() => setOffset((o) => o + 24)}
                className="rounded border border-zinc-200 px-2.5 py-1 hover:bg-zinc-50 disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 内化转化弹窗：学习理解 + 边界定位 + 联动触发岗位草稿二次优化 */}
      {internalizeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white p-5 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div>
              <h3 className="text-base font-semibold text-zinc-900">内化转化并同步优化简历</h3>
              <p className="mt-1 text-xs text-zinc-500">
                素材：{internalizeTarget.title}
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-800">1. 选择该经历在简历中的真实定位（防止越界虚构）</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(Object.keys(MATERIAL_POSITIONING_META) as Array<Exclude<MaterialPositioning, 'unassigned'>>).map(
                  (key) => {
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
                          active ? 'border-zinc-900 bg-zinc-50' : 'border-zinc-200 hover:border-zinc-300'
                        }`}
                      >
                        <div className="text-xs font-medium text-zinc-900">{meta.label}</div>
                        <div className="mt-1 text-[11px] text-zinc-500 leading-snug">{meta.hint}</div>
                      </button>
                    );
                  },
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="text-xs space-y-1">
                <span className="text-zinc-600">写入板块</span>
                <select
                  value={intSection}
                  onChange={(e) => setIntSection(e.target.value as '项目经历' | '工作经历' | '专业技能')}
                  className="w-full rounded border border-zinc-300 px-2.5 py-1.5 text-xs bg-white"
                >
                  <option value="项目经历">项目经历</option>
                  <option value="工作经历">工作经历</option>
                  <option value="专业技能">专业技能</option>
                </select>
              </label>
              <label className="text-xs space-y-1">
                <span className="text-zinc-600">交付阶段</span>
                <select
                  value={intDelivery}
                  onChange={(e) => setIntDelivery(e.target.value as 'prototype' | 'pilot' | 'live')}
                  className="w-full rounded border border-zinc-300 px-2.5 py-1.5 text-xs bg-white"
                >
                  <option value="prototype">方案/原型/研究</option>
                  <option value="pilot">试点运行</option>
                  <option value="live">已正式上线</option>
                </select>
              </label>
              <label className="text-xs space-y-1">
                <span className="text-zinc-600">经历分组标题</span>
                <input
                  type="text"
                  value={intGroup}
                  onChange={(e) => setIntGroup(e.target.value)}
                  className="w-full rounded border border-zinc-300 px-2.5 py-1.5 text-xs"
                />
              </label>
            </div>

            <div className="space-y-1">
              <div className="text-xs font-medium text-zinc-800">
                2. 写出你消化并脱敏后的真实简历要点（将直接写入母简历并记为「已掌握」）
              </div>
              <textarea
                rows={4}
                value={intText}
                onChange={(e) => setIntText(e.target.value)}
                placeholder="请用事实语言写出问题拆解、你的方案/规则设计以及边界指标；非本人直接主导的上线项目请保留“专题拆解/方案规划”定位。"
                className="w-full rounded-lg border border-zinc-300 p-2.5 text-xs"
              />
            </div>

            {drafts.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-zinc-800">
                  3. 叠加优化现有岗位草稿（可选：勾选后立即生成二次改写提案待审）
                </div>
                <div className="max-h-36 overflow-y-auto rounded-lg border border-zinc-200 p-2 space-y-1">
                  {drafts.map((d) => (
                    <label key={d.id} className="flex items-center gap-2 text-xs text-zinc-700">
                      <input
                        type="checkbox"
                        checked={intDraftIds.includes(d.id)}
                        onChange={(e) =>
                          setIntDraftIds((prev) =>
                            e.target.checked ? [...prev, d.id] : prev.filter((id) => id !== d.id),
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

            <div className="flex justify-end gap-2 pt-2 border-t border-zinc-100">
              <button
                type="button"
                onClick={() => setInternalizeTarget(null)}
                className="rounded-lg border border-zinc-200 px-3.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === 'internalize' || !intText.trim()}
                onClick={() => void submitInternalize()}
                className="rounded-lg bg-zinc-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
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
