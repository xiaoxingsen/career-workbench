'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { del, hasModel, modelHeaders, post, put } from '@/lib/career/client';
import type {
  CareerProfileSaveResult,
  CareerProfileView,
  MatchLensView,
  MatchLensWeights,
} from '@/lib/career/matching/types';
import { ConfirmActionDialog } from './confirm-action-dialog';
import { emitSummaryRefresh, useDirtyForm } from './use-dirty-guard';

interface CareerProfileDrawerProps {
  open: boolean;
  onClose: () => void;
  initialTab?: 'profile' | 'lenses';
  profile: CareerProfileView | null;
  lenses: MatchLensView[];
  activeLensId?: string;
  onSelectLens?: (lensId: string) => void;
  onSaved?: (result: CareerProfileSaveResult) => void;
  onRefresh: () => Promise<void>;
}

const WORK_MODE_PRESETS = ['现场办公', '混合办公', '远程/居家', '不加班/双休'];
const STAGE_PRESETS = ['大厂AI部门', '独角兽/准上市', 'B轮及以上', '高速成长创业团队', '国央企数智化'];

function splitCsv(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[,，、\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

const INPUT_CLS =
  'mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-brand/40';
const COMPACT_INPUT_CLS =
  'mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-brand/40';

export function CareerProfileDrawer({
  open,
  onClose,
  initialTab,
  profile,
  lenses,
  activeLensId,
  onSelectLens,
  onSaved,
  onRefresh,
}: CareerProfileDrawerProps) {
  const [tab, setTab] = useState<'profile' | 'lenses'>(initialTab ?? 'profile');
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Profile form state
  const [headline, setHeadline] = useState('');
  const [primaryDir, setPrimaryDir] = useState('');
  const [secondaryDirs, setSecondaryDirs] = useState<string[]>([]);
  const [citiesText, setCitiesText] = useState('');
  const [salaryMinK, setSalaryMinK] = useState(0);
  const [salaryMaxK, setSalaryMaxK] = useState(0);
  const [workModes, setWorkModes] = useState<string[]>([]);
  const [companyStages, setCompanyStages] = useState<string[]>([]);
  const [industriesText, setIndustriesText] = useState('');
  const [dealbreakersText, setDealbreakersText] = useState('');
  const [coreStrengthsText, setCoreStrengthsText] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [yearsOverride, setYearsOverride] = useState<string>('');

  // Cascade options
  const [syncDirectionConfirm, setSyncDirectionConfirm] = useState(true);
  const [syncHardRules, setSyncHardRules] = useState(true);

  // Lens editor state
  const [editingLensId, setEditingLensId] = useState<string>('');
  const [lensName, setLensName] = useState('');
  const [lensDesc, setLensDesc] = useState('');
  const [lensWeights, setLensWeights] = useState<MatchLensWeights>({
    resume_evidence: 45,
    direction_fit: 25,
    material_potential: 10,
    preference_fit: 20,
  });
  const [lensBoostDirs, setLensBoostDirs] = useState<string[]>([]);
  const [lensMinSalary, setLensMinSalary] = useState<string>('');
  const [lensCities, setLensCities] = useState('');
  const [lensMustKeywords, setLensMustKeywords] = useState('');
  const [lensExcludeKeywords, setLensExcludeKeywords] = useState('');
  const [lensDefault, setLensDefault] = useState(false);

  // New lens inline form
  const [creatingLens, setCreatingLens] = useState(false);
  const [newLensName, setNewLensName] = useState('');

  useEffect(() => {
    if (open && initialTab) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || !profile) return;
    const s = profile.stored;
    setHeadline(s.headline);
    setPrimaryDir(s.primaryDirectionKey);
    setSecondaryDirs(s.secondaryDirectionKeys);
    setCitiesText(s.preferredCities.join('、'));
    setSalaryMinK(s.targetSalaryMinK);
    setSalaryMaxK(s.targetSalaryMaxK);
    setWorkModes(s.workModes);
    setCompanyStages(s.companyStages);
    setIndustriesText(s.targetIndustries.join('、'));
    setDealbreakersText(s.dealbreakers.join('、'));
    setCoreStrengthsText(s.coreStrengths.join('\n'));
    setAiSummary(s.aiSummary);
    setYearsOverride(s.yearsExperienceOverride !== null ? String(s.yearsExperienceOverride) : '');
    setNotice(null);
    setError(null);
  }, [open, profile]);

  useEffect(() => {
    if (!open || lenses.length === 0) return;
    const chosen =
      lenses.find((l) => l.id === editingLensId) ??
      lenses.find((l) => l.id === activeLensId) ??
      lenses.find((l) => l.isDefault) ??
      lenses[0];
    if (chosen) {
      setEditingLensId(chosen.id);
      setLensName(chosen.name);
      setLensDesc(chosen.description);
      setLensWeights({ ...chosen.weights });
      setLensBoostDirs([...chosen.directionBoost]);
      setLensMinSalary(
        chosen.preferenceOverrides.minSalaryK !== undefined
          ? String(chosen.preferenceOverrides.minSalaryK)
          : '',
      );
      setLensCities((chosen.preferenceOverrides.preferredCities ?? []).join('、'));
      setLensMustKeywords((chosen.preferenceOverrides.mustIncludeKeywords ?? []).join('、'));
      setLensExcludeKeywords((chosen.preferenceOverrides.excludeKeywords ?? []).join('、'));
      setLensDefault(chosen.isDefault);
    }
  }, [open, lenses, activeLensId, editingLensId]);

  const activeLens = lenses.find((l) => l.id === editingLensId);
  const directions = profile?.snapshot.activeDirections ?? [];

  const profileDirty = Boolean(
    profile &&
      (headline !== profile.stored.headline ||
        primaryDir !== profile.stored.primaryDirectionKey ||
        secondaryDirs.join(',') !== profile.stored.secondaryDirectionKeys.join(',') ||
        citiesText !== profile.stored.preferredCities.join('、') ||
        salaryMinK !== profile.stored.targetSalaryMinK ||
        salaryMaxK !== profile.stored.targetSalaryMaxK ||
        workModes.join(',') !== profile.stored.workModes.join(',') ||
        companyStages.join(',') !== profile.stored.companyStages.join(',') ||
        industriesText !== profile.stored.targetIndustries.join('、') ||
        dealbreakersText !== profile.stored.dealbreakers.join('、') ||
        coreStrengthsText !== profile.stored.coreStrengths.join('\n') ||
        aiSummary !== profile.stored.aiSummary ||
        yearsOverride !==
          (profile.stored.yearsExperienceOverride !== null
            ? String(profile.stored.yearsExperienceOverride)
            : '')),
  );

  const lensDirty = Boolean(
    activeLens &&
      (lensName !== activeLens.name ||
        lensDesc !== activeLens.description ||
        lensDefault !== activeLens.isDefault ||
        lensWeights.resume_evidence !== activeLens.weights.resume_evidence ||
        lensWeights.direction_fit !== activeLens.weights.direction_fit ||
        lensWeights.material_potential !== activeLens.weights.material_potential ||
        lensWeights.preference_fit !== activeLens.weights.preference_fit ||
        lensBoostDirs.join(',') !== activeLens.directionBoost.join(',') ||
        lensMinSalary !==
          (activeLens.preferenceOverrides.minSalaryK !== undefined
            ? String(activeLens.preferenceOverrides.minSalaryK)
            : '') ||
        lensCities !== (activeLens.preferenceOverrides.preferredCities ?? []).join('、') ||
        lensMustKeywords !== (activeLens.preferenceOverrides.mustIncludeKeywords ?? []).join('、') ||
        lensExcludeKeywords !== (activeLens.preferenceOverrides.excludeKeywords ?? []).join('、')),
  );

  const isDirty = profileDirty || lensDirty;
  useDirtyForm('career-profile-drawer', open && isDirty);

  const attemptClose = () => {
    if (isDirty) {
      setDiscardConfirmOpen(true);
      return;
    }
    onClose();
  };

  if (!open) return null;

  async function handleSaveProfile() {
    setBusy('save-profile');
    setError(null);
    setNotice(null);
    try {
      const res = await put<CareerProfileSaveResult>('/api/career/profile', {
        headline,
        primaryDirectionKey: primaryDir,
        secondaryDirectionKeys: secondaryDirs,
        preferredCities: splitCsv(citiesText),
        targetSalaryMinK: Math.max(0, Number(salaryMinK) || 0),
        targetSalaryMaxK: Math.max(0, Number(salaryMaxK) || 0),
        workModes,
        companyStages,
        targetIndustries: splitCsv(industriesText),
        dealbreakers: splitCsv(dealbreakersText),
        coreStrengths: coreStrengthsText
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
        aiSummary,
        yearsExperienceOverride: yearsOverride.trim() ? Number(yearsOverride) : null,
        _cascade: {
          syncHardRules,
          syncDirectionConfirm,
        },
      });
      const notes: string[] = ['职业画像已保存，岗位发现池已按最新定位重算适配度'];
      if (res.cascade?.rescored > 0) notes.push(`重算 ${res.cascade.rescored} 岗年限门槛`);
      if (res.cascade?.directionSynced) notes.push('已同步主打方向确认状态');
      if (res.cascade?.hardRulesSynced) notes.push('已同步硬拦截底线');
      if (res.cascade?.staleAiReviews > 0) {
        notes.push(`${res.cascade.staleAiReviews} 条旧 AI 点评已标为过期（不再计入总分）`);
      }
      if ((res.cascade?.shortlistedDropped?.length ?? 0) > 0) {
        notes.push(`${res.cascade.shortlistedDropped.length} 个已收藏岗位分值明显下降，建议复核`);
      }
      const finalNotice = `${notes.join('；')}。`;
      setNotice(finalNotice);
      toast.success(finalNotice);
      emitSummaryRefresh();
      onSaved?.(res);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存职业画像失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleAiRefineProfile() {
    setBusy('ai-refine');
    setError(null);
    setNotice(null);
    try {
      const headers = hasModel() ? modelHeaders() : {};
      const res = await fetch('/api/career/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ action: 'ai_refine' }),
      });
      const json = (await res.json()) as { profile?: CareerProfileView; mode?: string; error?: string };
      if (!res.ok) throw new Error(json.error || '提炼职业画像失败');
      if (json.profile) {
        const s = json.profile.stored;
        setHeadline(s.headline);
        setCoreStrengthsText(s.coreStrengths.join('\n'));
        setAiSummary(s.aiSummary);
      }
      const refineMsg =
        json.mode === 'model'
          ? '已完成 AI 事实级职业定位提炼（仅基于已确认母简历事实，未混入未确认外部素材）。'
          : '已按本地结构化规则从母简历提炼职业画像（配置 AI 模型后可获得更强语义总结）。';
      setNotice(refineMsg);
      toast.success(refineMsg);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 提炼失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveLens() {
    if (!editingLensId) return;
    setBusy('save-lens');
    setError(null);
    setNotice(null);
    try {
      const prefOverrides: Record<string, unknown> = {};
      if (lensMinSalary.trim() !== '') {
        prefOverrides.minSalaryK = Math.max(0, Number(lensMinSalary) || 0);
      }
      const cities = splitCsv(lensCities);
      if (cities.length) prefOverrides.preferredCities = cities;
      const must = splitCsv(lensMustKeywords);
      if (must.length) prefOverrides.mustIncludeKeywords = must;
      const exc = splitCsv(lensExcludeKeywords);
      if (exc.length) prefOverrides.excludeKeywords = exc;

      const res = await fetch(`/api/career/lenses/${editingLensId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: lensName,
          description: lensDesc,
          weights: lensWeights,
          directionBoost: lensBoostDirs,
          preferenceOverrides: prefOverrides,
          isDefault: lensDefault,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || '保存评分视角失败');
      setNotice(`评分视角「${lensName}」已更新。`);
      toast.success(`评分视角「${lensName}」已更新`);
      emitSummaryRefresh();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存评分视角失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateLens() {
    if (!newLensName.trim()) {
      setError('请填写新视角名称');
      return;
    }
    setBusy('create-lens');
    setError(null);
    try {
      const res = await post<{ lens: MatchLensView }>('/api/career/lenses', {
        name: newLensName.trim(),
        description: '自定义多维度岗位评分视角',
        weights: lensWeights,
        directionBoost: lensBoostDirs,
      });
      setCreatingLens(false);
      setNewLensName('');
      setEditingLensId(res.lens.id);
      onSelectLens?.(res.lens.id);
      setNotice(`已创建自定义视角「${res.lens.name}」。`);
      toast.success(`已创建自定义视角「${res.lens.name}」`);
      emitSummaryRefresh();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建视角失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleDuplicateLens() {
    if (!editingLensId) return;
    setBusy('dup-lens');
    setError(null);
    try {
      const res = await post<{ lens: MatchLensView }>('/api/career/lenses', {
        action: 'duplicate',
        sourceId: editingLensId,
      });
      setEditingLensId(res.lens.id);
      onSelectLens?.(res.lens.id);
      setNotice(`已复制视角为「${res.lens.name}」，可自由调整权重。`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '复制视角失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleResetBuiltinLens() {
    if (!editingLensId || !activeLens?.isBuiltin) return;
    setBusy('reset-lens');
    setError(null);
    try {
      await post(`/api/career/lenses/${editingLensId}`, { action: 'reset' });
      setNotice('已重置该内置评分视角的默认参数。');
      toast.success('已重置评分视角默认参数');
      emitSummaryRefresh();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleDeleteLens() {
    if (!editingLensId || activeLens?.isBuiltin) return;
    setBusy('delete-lens');
    setError(null);
    try {
      await del(`/api/career/lenses/${editingLensId}`);
      setEditingLensId('');
      setNotice('已删除自定义评分视角。');
      toast.success('已删除自定义评分视角');
      emitSummaryRefresh();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除视角失败');
    } finally {
      setBusy(null);
    }
  }

  const weightTotal =
    lensWeights.resume_evidence +
    lensWeights.direction_fit +
    lensWeights.material_potential +
    lensWeights.preference_fit;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              职业画像 & 可插拔评分视角中心
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              统一沉淀你的求职定位与条件偏好，并用「内置预设 + 自定义扩展」的评分视角驱动岗位发现排序与可视化象限。
            </p>
          </div>
          <button
            type="button"
            onClick={attemptClose}
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            关闭
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-border bg-muted/40 px-6">
          <button
            type="button"
            onClick={() => setTab('profile')}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === 'profile'
                ? 'border-brand text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            我的职业画像
          </button>
          <button
            type="button"
            onClick={() => setTab('lenses')}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === 'lenses'
                ? 'border-brand text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            评分视角插件管理 ({lenses.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {tab === 'profile' && profile && (
            <div className="space-y-5">
              {/* Live Grounded Snapshot */}
              <div className="space-y-2.5 rounded-xl border border-sky-200 bg-sky-50/50 p-4 dark:border-sky-900 dark:bg-sky-950/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-sky-900 dark:text-sky-200">
                    实时联动底座快照（只读实证，严格隔离外部参考素材）
                  </div>
                  <button
                    type="button"
                    disabled={busy === 'ai-refine'}
                    onClick={() => void handleAiRefineProfile()}
                    className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
                  >
                    {busy === 'ai-refine' ? '正在提炼…' : 'AI 基于已确认事实提炼'}
                  </button>
                </div>
                <div className="grid gap-2 text-xs text-foreground sm:grid-cols-4">
                  <div className="rounded-lg border border-sky-100 bg-background px-3 py-2 dark:border-sky-900/60">
                    <div className="text-[11px] text-muted-foreground">母简历实证</div>
                    <div className="mt-0.5 font-semibold">
                      {profile.snapshot.confirmedFactCount} 条（v{profile.snapshot.masterRevision}）
                    </div>
                  </div>
                  <div className="rounded-lg border border-sky-100 bg-background px-3 py-2 dark:border-sky-900/60">
                    <div className="text-[11px] text-muted-foreground">推断相关年限</div>
                    <div className="mt-0.5 font-semibold">
                      {profile.snapshot.inferredYears !== null ? `约 ${profile.snapshot.inferredYears} 年` : '未识别'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-sky-100 bg-background px-3 py-2 dark:border-sky-900/60">
                    <div className="text-[11px] text-muted-foreground">技能成长（在学）</div>
                    <div className="mt-0.5 font-semibold">
                      {profile.snapshot.learningSkills.length} 项
                    </div>
                  </div>
                  <div className="rounded-lg border border-sky-100 bg-background px-3 py-2 dark:border-sky-900/60">
                    <div className="text-[11px] text-muted-foreground">外部参考素材池</div>
                    <div className="mt-0.5 font-semibold">
                      {profile.snapshot.materialSummary.totalMaterials} 份（仅作潜力提示）
                    </div>
                  </div>
                </div>
                {profile.snapshot.topSkills.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-muted-foreground">高频已确认技能：</span>
                    {profile.snapshot.topSkills.slice(0, 8).map((sk) => (
                      <span
                        key={sk}
                        className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                      >
                        {sk}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Editable Profile Fields */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-foreground">
                    一句话职业定位（用于搜岗对齐与招呼语背景）
                  </label>
                  <input
                    type="text"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                    placeholder="例如：AI Agent 与 B端复杂系统产品经理（5年经验，擅长规则引擎与评测闭环）"
                    className={INPUT_CLS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">主打求职方向</label>
                  <select
                    value={primaryDir}
                    onChange={(e) => setPrimaryDir(e.target.value)}
                    className={INPUT_CLS}
                  >
                    <option value="">自动识别 / 不固定</option>
                    {directions.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">
                    确认工作年限（参与 JD 年限门槛核实，留空则自动推断）
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={40}
                    value={yearsOverride}
                    onChange={(e) => setYearsOverride(e.target.value)}
                    placeholder="例如：5"
                    className={INPUT_CLS}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-foreground">次要探索方向（多选）</label>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {directions
                      .filter((d) => d.key !== primaryDir)
                      .map((d) => {
                        const active = secondaryDirs.includes(d.key);
                        return (
                          <button
                            key={d.key}
                            type="button"
                            onClick={() =>
                              setSecondaryDirs((prev) =>
                                prev.includes(d.key)
                                  ? prev.filter((k) => k !== d.key)
                                  : [...prev, d.key],
                              )
                            }
                            className={`rounded-full border px-3 py-1 text-xs transition ${
                              active
                                ? 'border-brand bg-brand text-brand-foreground'
                                : 'border-border bg-background text-foreground hover:bg-accent'
                            }`}
                          >
                            {d.name}
                          </button>
                        );
                      })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">
                    期望城市（顿号或逗号分隔，首城同步实时采集默认城市）
                  </label>
                  <input
                    type="text"
                    value={citiesText}
                    onChange={(e) => setCitiesText(e.target.value)}
                    placeholder="例如：深圳、上海、杭州"
                    className={INPUT_CLS}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-foreground">期望月薪下限 (K)</label>
                    <input
                      type="number"
                      min={0}
                      value={salaryMinK}
                      onChange={(e) => setSalaryMinK(Number(e.target.value) || 0)}
                      className={INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-foreground">期望月薪上限 (K)</label>
                    <input
                      type="number"
                      min={0}
                      value={salaryMaxK}
                      onChange={(e) => setSalaryMaxK(Number(e.target.value) || 0)}
                      className={INPUT_CLS}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">工作方式偏好</label>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {WORK_MODE_PRESETS.map((mode) => {
                      const active = workModes.includes(mode);
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() =>
                            setWorkModes((prev) =>
                              prev.includes(mode)
                                ? prev.filter((x) => x !== mode)
                                : [...prev, mode],
                            )
                          }
                          className={`rounded-lg border px-2.5 py-1 text-xs ${
                            active
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200'
                              : 'border-border bg-background text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {mode}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">公司阶段偏好</label>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {STAGE_PRESETS.map((st) => {
                      const active = companyStages.includes(st);
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() =>
                            setCompanyStages((prev) =>
                              prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st],
                            )
                          }
                          className={`rounded-lg border px-2.5 py-1 text-xs ${
                            active
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200'
                              : 'border-border bg-background text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {st}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">
                    偏好赛道 / 行业（顿号分隔）
                  </label>
                  <input
                    type="text"
                    value={industriesText}
                    onChange={(e) => setIndustriesText(e.target.value)}
                    placeholder="例如：人工智能、具身机器人、智能制造、ToB SaaS"
                    className={INPUT_CLS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground">
                    偏好扣分避坑词（命中扣偏好分，可选同步硬拦截）
                  </label>
                  <input
                    type="text"
                    value={dealbreakersText}
                    onChange={(e) => setDealbreakersText(e.target.value)}
                    placeholder="例如：外包、驻场、销售、单休、出差50%"
                    className={INPUT_CLS}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-foreground">
                    核心真实优势（每行一条，源自母简历实证）
                  </label>
                  <textarea
                    rows={3}
                    value={coreStrengthsText}
                    onChange={(e) => setCoreStrengthsText(e.target.value)}
                    placeholder="点击上方「AI 基于已确认事实提炼」自动汇总，也可手工精修…"
                    className={`${INPUT_CLS} text-xs`}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-foreground">职业定位综述</label>
                  <textarea
                    rows={2}
                    value={aiSummary}
                    onChange={(e) => setAiSummary(e.target.value)}
                    className={`${INPUT_CLS} text-xs`}
                  />
                </div>
              </div>

              {/* Cascade Options */}
              <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3.5 text-xs">
                <div className="font-medium text-foreground">保存后级联联动选项</div>
                <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={syncDirectionConfirm}
                    onChange={(e) => setSyncDirectionConfirm(e.target.checked)}
                  />
                  <span>同步将主打方向设为「方向与素材」已确认（保持方向推荐一致）</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={syncHardRules}
                    onChange={(e) => setSyncHardRules(e.target.checked)}
                  />
                  <span>同步更新「采集硬拦截」底线（将期望月薪下限与避坑词写入硬拦截规则并重算拦截）</span>
                </label>
              </div>
            </div>
          )}

          {tab === 'lenses' && (
            <div className="grid gap-5 md:grid-cols-12">
              {/* Lens Selector List */}
              <div className="space-y-2 md:col-span-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">全部视角插件</span>
                  <button
                    type="button"
                    onClick={() => setCreatingLens((v) => !v)}
                    className="rounded border border-border bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent"
                  >
                    + 新建视角
                  </button>
                </div>

                {creatingLens && (
                  <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 dark:border-indigo-900 dark:bg-indigo-950/40">
                    <input
                      type="text"
                      value={newLensName}
                      onChange={(e) => setNewLensName(e.target.value)}
                      placeholder="新视角名称（如：AI硬核冲刺）"
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCreatingLens(false)}
                        className="rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busy === 'create-lens'}
                        onClick={() => void handleCreateLens()}
                        className="rounded bg-brand px-2.5 py-1 text-[11px] font-medium text-brand-foreground"
                      >
                        创建
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  {lenses.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setEditingLensId(l.id)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        editingLensId === l.id
                          ? 'border-brand bg-accent/60 shadow-xs'
                          : 'border-border bg-background hover:bg-accent/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-foreground">{l.name}</span>
                        <div className="flex gap-1">
                          {l.isDefault && (
                            <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
                              默认
                            </span>
                          )}
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {l.isBuiltin ? '内置' : '自定义'}
                          </span>
                        </div>
                      </div>
                      <div className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                        {l.description}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Active Lens Config */}
              {activeLens && (
                <div className="space-y-4 rounded-xl border border-border bg-muted/30 p-4 md:col-span-8">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-foreground">
                      编辑视角：{activeLens.name}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleDuplicateLens()}
                        disabled={busy === 'dup-lens'}
                        className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                      >
                        复制为新视角
                      </button>
                      {activeLens.isBuiltin ? (
                        <button
                          type="button"
                          onClick={() => void handleResetBuiltinLens()}
                          disabled={busy === 'reset-lens'}
                          className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300"
                        >
                          重置默认
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleDeleteLens()}
                          disabled={busy === 'delete-lens'}
                          className="rounded-lg border border-rose-200 bg-background px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-foreground">视角名称</label>
                      <input
                        type="text"
                        value={lensName}
                        onChange={(e) => setLensName(e.target.value)}
                        className={INPUT_CLS}
                      />
                    </div>
                    <div className="flex items-end pb-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                        <input
                          type="checkbox"
                          checked={lensDefault}
                          onChange={(e) => setLensDefault(e.target.checked)}
                        />
                        设为「岗位发现」默认启动视角
                      </label>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-foreground">说明</label>
                      <input
                        type="text"
                        value={lensDesc}
                        onChange={(e) => setLensDesc(e.target.value)}
                        className={COMPACT_INPUT_CLS}
                      />
                    </div>
                  </div>

                  {/* 4-Dimension Weights */}
                  <div className="space-y-2 rounded-xl border border-border bg-background p-3.5">
                    <div className="flex items-center justify-between text-xs font-medium text-foreground">
                      <span>四维评分权重配比（自动按总和 {weightTotal} 归一化）</span>
                    </div>
                    {(
                      [
                        ['resume_evidence', '母简历硬凭证（真实经历命中）'],
                        ['direction_fit', '求职方向匹配度'],
                        ['material_potential', '外部参考素材与成长潜力（仅参考提示）'],
                        ['preference_fit', '薪资/城市/工作方式偏好'],
                      ] as const
                    ).map(([key, label]) => (
                      <div key={key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">{label}</span>
                          <span className="font-mono font-semibold text-foreground">
                            {lensWeights[key]} ({weightTotal > 0 ? Math.round((lensWeights[key] / weightTotal) * 100) : 0}%)
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={lensWeights[key]}
                          onChange={(e) =>
                            setLensWeights((prev) => ({
                              ...prev,
                              [key]: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-brand"
                        />
                      </div>
                    ))}
                  </div>

                  {/* Direction Boost & Overrides */}
                  <div className="space-y-2 rounded-xl border border-border bg-background p-3.5">
                    <div className="text-xs font-medium text-foreground">
                      该视角重点倾斜方向（命中时方向分 +15）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {directions.map((d) => {
                        const active = lensBoostDirs.includes(d.key);
                        return (
                          <button
                            key={d.key}
                            type="button"
                            onClick={() =>
                              setLensBoostDirs((prev) =>
                                prev.includes(d.key)
                                  ? prev.filter((k) => k !== d.key)
                                  : [...prev, d.key],
                              )
                            }
                            className={`rounded-full border px-2.5 py-0.5 text-xs ${
                              active
                                ? 'border-brand bg-brand text-brand-foreground'
                                : 'border-border bg-muted/50 text-foreground'
                            }`}
                          >
                            {d.name}
                          </button>
                        );
                      })}
                    </div>

                    <details className="mt-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                      <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground hover:text-foreground">
                        高级覆盖项：仅当前视角生效的薪资 / 城市 / 关键词规则
                      </summary>
                      <div className="grid gap-2.5 pt-2 sm:grid-cols-2">
                        <div>
                          <label className="block text-[11px] text-muted-foreground">
                            视角覆盖最低薪资 (K，留空用画像/全局设置)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={lensMinSalary}
                            onChange={(e) => setLensMinSalary(e.target.value)}
                            placeholder="留空不覆盖"
                            className={COMPACT_INPUT_CLS}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-muted-foreground">
                            视角限定城市（顿号分隔，留空不覆盖）
                          </label>
                          <input
                            type="text"
                            value={lensCities}
                            onChange={(e) => setLensCities(e.target.value)}
                            placeholder="例如：深圳、上海"
                            className={COMPACT_INPUT_CLS}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-muted-foreground">
                            必含优先词（加分，否则扣偏好分）
                          </label>
                          <input
                            type="text"
                            value={lensMustKeywords}
                            onChange={(e) => setLensMustKeywords(e.target.value)}
                            placeholder="例如：Agent、RAG、双休"
                            className={COMPACT_INPUT_CLS}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-muted-foreground">
                            额外排除词（命中即重扣分）
                          </label>
                          <input
                            type="text"
                            value={lensExcludeKeywords}
                            onChange={(e) => setLensExcludeKeywords(e.target.value)}
                            placeholder="例如：外包、兼职"
                            className={COMPACT_INPUT_CLS}
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-border bg-muted/40 px-6 py-3.5">
          <span className="text-xs text-muted-foreground">
            所有配置仅存储在本地 SQLite，跨设备备份时可随全量包导出恢复。
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={attemptClose}
              className="rounded-lg border border-border bg-background px-4 py-2 text-xs font-medium text-foreground hover:bg-accent"
            >
              {isDirty ? '关闭（有未保存修改）' : '关闭'}
            </button>
            {tab === 'profile' ? (
              <button
                type="button"
                disabled={busy === 'save-profile'}
                onClick={() => void handleSaveProfile()}
                className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busy === 'save-profile' ? '保存中…' : '保存职业画像'}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy === 'save-lens' || !activeLens}
                onClick={() => void handleSaveLens()}
                className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
              >
                {busy === 'save-lens' ? '保存中…' : '保存视角设置'}
              </button>
            )}
          </div>
        </div>
      </div>
      <ConfirmActionDialog
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title="放弃未保存修改？"
        description="职业画像或评分视角有未保存的更改，关闭后将不会写入本地数据库。"
        confirmText="放弃并关闭"
        cancelText="继续编辑"
        variant="destructive"
        onConfirm={() => {
          setDiscardConfirmOpen(false);
          onClose();
        }}
      />
    </div>
  );
}
