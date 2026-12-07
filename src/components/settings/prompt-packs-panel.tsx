'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Plus, RotateCcw, Sparkles, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { del, patch, post, put, request } from '@/lib/career/client';
import type { PromptPackView } from '@/lib/career/optimizer/types';

const LEGACY_STYLES_KEY = 'career_custom_optimize_styles_v1';

interface PromptsListResponse {
  items: PromptPackView[];
  defaultStages: Record<
    'select' | 'clarify' | 'rewrite' | 'review' | 'depthFaithful' | 'depthEnrich' | 'depthElevate',
    string
  >;
}

export function PromptPacksPanel() {
  const [items, setItems] = useState<PromptPackView[]>([]);
  const [defaultStages, setDefaultStages] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [legacyCount, setLegacyCount] = useState(0);

  // Editor state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [directionKey, setDirectionKey] = useState('');
  const [rewritePrompt, setRewritePrompt] = useState('');
  const [selectPrompt, setSelectPrompt] = useState('');
  const [clarifyPrompt, setClarifyPrompt] = useState('');
  const [reviewPrompt, setReviewPrompt] = useState('');
  const [depthFaithfulPrompt, setDepthFaithfulPrompt] = useState('');
  const [depthEnrichPrompt, setDepthEnrichPrompt] = useState('');
  const [depthElevatePrompt, setDepthElevatePrompt] = useState('');
  const [bannedWordsText, setBannedWordsText] = useState('');
  const [enableDeepReview, setEnableDeepReview] = useState(false);
  const [autoRetry, setAutoRetry] = useState(true);
  const [includeSkeleton, setIncludeSkeleton] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async (preferId?: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await request<PromptsListResponse>('/api/career/prompts');
      setItems(res.items);
      setDefaultStages(res.defaultStages ?? {});
      const target =
        (preferId && res.items.find((p) => p.id === preferId)) ||
        res.items.find((p) => p.id === selectedId) ||
        res.items.find((p) => p.isDefault) ||
        res.items[0];
      if (target) {
        syncEditor(target);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载提示词库失败');
    } finally {
      setLoading(false);
    }
  };

  const syncEditor = (pack: PromptPackView) => {
    setSelectedId(pack.id);
    setName(pack.name);
    setDescription(pack.description);
    setDirectionKey(pack.directionKey);
    setRewritePrompt(pack.stages.rewrite ?? '');
    setSelectPrompt(pack.stages.select ?? '');
    setClarifyPrompt(pack.stages.clarify ?? '');
    setReviewPrompt(pack.stages.review ?? '');
    setDepthFaithfulPrompt(pack.stages.depthFaithful ?? '');
    setDepthEnrichPrompt(pack.stages.depthEnrich ?? '');
    setDepthElevatePrompt(pack.stages.depthElevate ?? '');
    setBannedWordsText(pack.writingGuard.bannedWords.join('、'));
    setEnableDeepReview(pack.options.enableDeepReview);
    setAutoRetry(pack.options.autoRetryOnSevereRisk);
    setIncludeSkeleton(pack.options.includeGlobalSkeleton);
    setIsDefault(pack.isDefault);
  };

  useEffect(() => {
    void load();
    try {
      const raw = window.localStorage.getItem(LEGACY_STYLES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setLegacyCount(parsed.length);
      }
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = items.find((p) => p.id === selectedId) ?? null;

  const handleSave = async () => {
    if (!selected) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const bannedWords = bannedWordsText
        .split(/[、,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await patch<PromptPackView>(`/api/career/prompts/${selected.id}`, {
        name,
        description,
        directionKey,
        isDefault,
        stages: {
          rewrite: rewritePrompt.trim() || undefined,
          select: selectPrompt.trim() || undefined,
          clarify: clarifyPrompt.trim() || undefined,
          review: reviewPrompt.trim() || undefined,
          depthFaithful: depthFaithfulPrompt.trim() || undefined,
          depthEnrich: depthEnrichPrompt.trim() || undefined,
          depthElevate: depthElevatePrompt.trim() || undefined,
        },
        writingGuard: {
          bannedWords,
        },
        options: {
          enableDeepReview,
          autoRetryOnSevereRisk: autoRetry,
          includeGlobalSkeleton: includeSkeleton,
        },
      });
      setNotice(`已保存提示词方案「${updated.name}」`);
      await load(updated.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async () => {
    if (!selected) return;
    setSaving(true);
    setError('');
    try {
      const created = await post<PromptPackView>('/api/career/prompts', {
        action: 'duplicate',
        sourceId: selected.id,
      });
      setNotice(`已复制为自定义方案「${created.name}」`);
      await load(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '复制失败');
    } finally {
      setSaving(false);
    }
  };

  const handleNewBlank = async () => {
    setSaving(true);
    setError('');
    try {
      const created = await post<PromptPackView>('/api/career/prompts', {
        name: `自定义方案 ${items.filter((i) => !i.builtin).length + 1}`,
        description: '用户新建自定义提示词方案',
        stages: {
          rewrite: defaultStages.rewrite ?? '',
        },
      });
      setNotice(`已创建「${created.name}」`);
      await load(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selected || selected.builtin) return;
    setSaving(true);
    setError('');
    try {
      await del(`/api/career/prompts/${selected.id}`);
      setNotice(`已删除「${selected.name}」`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setSaving(false);
    }
  };

  const handleResetBuiltin = async () => {
    if (!selected || !selected.builtin) return;
    setSaving(true);
    setError('');
    try {
      const reset = await post<PromptPackView>(`/api/career/prompts/${selected.id}`, {});
      setNotice(`已将内置方案「${reset.name}」恢复为默认规则`);
      await load(reset.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleMigrateLegacy = async () => {
    try {
      const raw = window.localStorage.getItem(LEGACY_STYLES_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const res = await put<{ imported: PromptPackView[]; skipped: number }>('/api/career/prompts', {
        items: parsed,
      });
      setNotice(`已迁移 ${res.imported.length} 条旧版自定义风格到提示词库`);
      setLegacyCount(0);
      await load(res.imported[0]?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '迁移失败');
    }
  };

  const handleExport = () => {
    const payload = JSON.stringify(items, null, 2);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'career-prompt-packs.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text());
      const res = await put<{ imported: PromptPackView[]; skipped: number }>('/api/career/prompts', {
        items: parsed,
      });
      setNotice(`已导入 ${res.imported.length} 套提示词方案`);
      await load(res.imported[0]?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入 JSON 格式无效');
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-zinc-500">
          内置 5 套 PM 范式预设 + 自定义扩展，母简历页与岗位精修页共用，随全量备份迁移。
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {legacyCount > 0 && (
            <Button type="button" size="xs" variant="outline" onClick={() => void handleMigrateLegacy()}>
              迁移旧版自定义风格 ({legacyCount})
            </Button>
          )}
          <Button type="button" size="xs" variant="outline" onClick={() => void handleNewBlank()} disabled={saving}>
            <Plus className="mr-1 h-3 w-3" />
            新建方案
          </Button>
          <Button type="button" size="xs" variant="outline" onClick={handleExport}>
            <Download className="mr-1 h-3 w-3" />
            导出
          </Button>
          <Button type="button" size="xs" variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload className="mr-1 h-3 w-3" />
            导入
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {error && <div className="rounded-md bg-rose-50 px-3 py-2 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{error}</div>}
      {notice && <div className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{notice}</div>}

      {loading ? (
        <div className="py-6 text-center text-zinc-400">正在加载提示词库…</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {items.map((pack) => {
              const active = pack.id === selectedId;
              return (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => syncEditor(pack)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{pack.name}</span>
                  {pack.isDefault && <span className="rounded bg-sky-500/20 px-1 text-[10px]">默认</span>}
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                  {selected.builtin ? '内置预设（可修改或复制自定义）' : '自定义提示词包'}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button type="button" size="xs" variant="outline" onClick={() => void handleDuplicate()} disabled={saving}>
                    <Copy className="mr-1 h-3 w-3" />
                    复制为新方案
                  </Button>
                  {selected.builtin ? (
                    <Button type="button" size="xs" variant="ghost" onClick={() => void handleResetBuiltin()} disabled={saving}>
                      <RotateCcw className="mr-1 h-3 w-3" />
                      重置默认
                    </Button>
                  ) : (
                    <Button type="button" size="xs" variant="ghost" className="text-rose-600" onClick={() => void handleDelete()} disabled={saving}>
                      <Trash2 className="mr-1 h-3 w-3" />
                      删除
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-[11px]">方案名称</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">关联求职方向 Key（可选，如 ai_pm / b2b_pm）</Label>
                  <Input value={directionKey} onChange={(e) => setDirectionKey(e.target.value)} placeholder="留空表示通用" className="h-8 text-xs" />
                </div>
              </div>

              <div className="space-y-1">
                <Label className="text-[11px]">方案说明</Label>
                <Input value={description} onChange={(e) => setDescription(e.target.value)} className="h-8 text-xs" />
              </div>

              <div className="space-y-1">
                <Label className="text-[11px]">1) 改写风格模板（rewrite）</Label>
                <Textarea
                  rows={3}
                  value={rewritePrompt}
                  onChange={(e) => setRewritePrompt(e.target.value)}
                  placeholder={defaultStages.rewrite}
                  className="text-xs"
                />
              </div>

              <details className="space-y-2 rounded border border-zinc-100 bg-zinc-50/70 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/40">
                <summary className="cursor-pointer font-medium text-zinc-700 dark:text-zinc-300">
                  三档润色力度策略：1档·原貌精修 / 2档·素材扩写 / 3档·升维重构（可微调扩展）
                </summary>
                <div className="mt-2 space-y-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-emerald-700 dark:text-emerald-300">
                      1档·原貌精修（faithful，留空继承默认）
                    </Label>
                    <Textarea
                      rows={2}
                      value={depthFaithfulPrompt}
                      onChange={(e) => setDepthFaithfulPrompt(e.target.value)}
                      placeholder={defaultStages.depthFaithful}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-sky-700 dark:text-sky-300">
                      2档·素材扩写（enrich，留空继承默认）
                    </Label>
                    <Textarea
                      rows={3}
                      value={depthEnrichPrompt}
                      onChange={(e) => setDepthEnrichPrompt(e.target.value)}
                      placeholder={defaultStages.depthEnrich}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-amber-700 dark:text-amber-300">
                      3档·升维重构（elevate，留空继承默认）
                    </Label>
                    <Textarea
                      rows={3}
                      value={depthElevatePrompt}
                      onChange={(e) => setDepthElevatePrompt(e.target.value)}
                      placeholder={defaultStages.depthElevate}
                      className="text-xs"
                    />
                  </div>
                </div>
              </details>

              <details className="space-y-2 rounded border border-zinc-100 bg-zinc-50/70 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/40">
                <summary className="cursor-pointer font-medium text-zinc-700 dark:text-zinc-300">
                  高级阶段模板：选材（select） / 追问（clarify） / 审稿（review）与去 AI 味黑名单
                </summary>
                <div className="mt-2 space-y-2">
                  <div className="space-y-1">
                    <Label className="text-[11px]">2) 选材查证指令（select，留空继承默认）</Label>
                    <Textarea rows={2} value={selectPrompt} onChange={(e) => setSelectPrompt(e.target.value)} placeholder={defaultStages.select} className="text-xs" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">3) 单点追问指令（clarify，留空继承默认）</Label>
                    <Textarea rows={2} value={clarifyPrompt} onChange={(e) => setClarifyPrompt(e.target.value)} placeholder={defaultStages.clarify} className="text-xs" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">4) 招聘官审稿清单（review，留空继承默认）</Label>
                    <Textarea rows={3} value={reviewPrompt} onChange={(e) => setReviewPrompt(e.target.value)} placeholder={defaultStages.review} className="text-xs" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">去 AI 味禁用词（顿号或逗号分隔）</Label>
                    <Textarea rows={2} value={bannedWordsText} onChange={(e) => setBannedWordsText(e.target.value)} className="text-xs" />
                  </div>
                </div>
              </details>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex items-center justify-between rounded border border-zinc-100 px-2.5 py-1.5 dark:border-zinc-800">
                  <span>设为全局默认方案</span>
                  <Switch checked={isDefault} onCheckedChange={setIsDefault} />
                </label>
                <label className="flex items-center justify-between rounded border border-zinc-100 px-2.5 py-1.5 dark:border-zinc-800">
                  <span>默认开启双轮审稿</span>
                  <Switch checked={enableDeepReview} onCheckedChange={setEnableDeepReview} />
                </label>
                <label className="flex items-center justify-between rounded border border-zinc-100 px-2.5 py-1.5 dark:border-zinc-800">
                  <span>严重红标自动纠偏重改 1 次</span>
                  <Switch checked={autoRetry} onCheckedChange={setAutoRetry} />
                </label>
                <label className="flex items-center justify-between rounded border border-zinc-100 px-2.5 py-1.5 dark:border-zinc-800">
                  <span>自动附带只读全局简历骨架</span>
                  <Switch checked={includeSkeleton} onCheckedChange={setIncludeSkeleton} />
                </label>
              </div>

              <div className="flex justify-end">
                <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving || !name.trim()}>
                  <Check className="mr-1 h-3.5 w-3.5" />
                  {saving ? '保存中…' : '保存当前方案'}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
