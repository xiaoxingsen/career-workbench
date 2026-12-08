'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Briefcase,
  Check,
  FileJson,
  FileText,
  FolderOpen,
  Layers,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { MasterPage } from './master-page';
import { MaterialDetailDrawer } from './material-detail-drawer';
import { Notice } from './notice';
import { emitSummaryRefresh } from './use-dirty-guard';
import { del, patch, post, request } from '@/lib/career/client';
import {
  MATERIAL_ROLE_BADGE,
  type MaterialPositioning,
  type MaterialsListResponse,
  type ReferenceMaterialView,
} from '@/lib/career/materials-types';
import { classifyVaultFile, type VaultUploadRole } from '@/lib/career/vault-classify';

interface QueuedVaultFile {
  id: string;
  file: File;
  role: VaultUploadRole;
  sizeLabel: string;
}

const ROLE_META: Record<
  VaultUploadRole,
  { label: string; badgeClass: string; desc: string }
> = {
  master_resume: {
    label: '简历底稿',
    badgeClass:
      'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200',
    desc: '解析入结构化底稿，保留教育/公司/时间硬锚点',
  },
  verified_work: {
    label: '📘 亲历项目素材',
    badgeClass:
      'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200',
    desc: '个人复盘/方案/PRD/PPT/数据表，可合成跨素材项目经历',
  },
  domain_study: {
    label: '📙 行业参考',
    badgeClass:
      'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200',
    desc: '行业调研/竞品/术语参考（严格隔离，不偷渡外部指标）',
  },
};

function nextRole(current: VaultUploadRole): VaultUploadRole {
  if (current === 'master_resume') return 'verified_work';
  if (current === 'verified_work') return 'domain_study';
  return 'master_resume';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function VaultPage({ active, keepEditor, masterFactCount, profileConfigured, hasCareerJobs }: {
  active: boolean;
  keepEditor: boolean;
  masterFactCount: number;
  profileConfigured: boolean;
  hasCareerJobs: boolean;
}) {
  const [zone, setZone] = useState<'all' | 'master' | 'materials'>('all');
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Materials pool state
  const [pool, setPool] = useState<MaterialsListResponse | null>(null);
  const [poolSearch, setPoolSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | MaterialPositioning>('all');
  const [poolOffset, setPoolOffset] = useState(0);
  const [loadingPool, setLoadingPool] = useState(false);

  // Dropzone & Upload Queue
  const [dragOver, setDragOver] = useState(false);
  const [queue, setQueue] = useState<QueuedVaultFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Paste text mode
  const [showPaste, setShowPaste] = useState(false);
  const [pasteRole, setPasteRole] = useState<VaultUploadRole>('verified_work');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteOrg, setPasteOrg] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [savingPaste, setSavingPaste] = useState(false);

  // JSON index mode
  const [showJsonImport, setShowJsonImport] = useState(false);
  const [jsonPath, setJsonPath] = useState('');
  const [importingJson, setImportingJson] = useState(false);

  // Detail drawer & feedback
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailMaterial, setDetailMaterial] = useState<ReferenceMaterialView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    const sp = new URLSearchParams(window.location.search);
    const z = sp.get('zone');
    if (z === 'materials' || z === 'master' || z === 'all') {
      setZone(z);
    }
  }, [active]);

  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(poolSearch.trim()), 160);
    return () => clearTimeout(timer);
  }, [poolSearch]);

  const poolSequence = useRef(0);
  const loadPool = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++poolSequence.current;
    setLoadingPool(true);
    try {
      const sp = new URLSearchParams();
      if (search) sp.set('search', search);
      sp.set('limit', '60');
      sp.set('offset', String(poolOffset));
      const res = await request<MaterialsListResponse>(`/api/career/materials?${sp.toString()}`, { signal });
      if (sequence === poolSequence.current && !signal?.aborted) setPool(res);
    } catch (err) {
      if (sequence === poolSequence.current && !signal?.aborted) setError(err instanceof Error ? err.message : '加载素材库失败');
    } finally {
      if (sequence === poolSequence.current && !signal?.aborted) setLoadingPool(false);
    }
  }, [search, poolOffset]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadPool(controller.signal);
    return () => controller.abort();
  }, [active, loadPool, refreshSignal]);

  const enqueueFiles = useCallback(async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const jsonFiles = incoming.filter((f) => f.name.toLowerCase().endsWith('.json'));
    const docFiles = incoming.filter((f) => !f.name.toLowerCase().endsWith('.json'));

    if (jsonFiles.length > 0) {
      for (const jf of jsonFiles) {
        try {
          const text = await jf.text();
          const parsed = JSON.parse(text) as unknown;
          const rawItems = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown[] }).items)
              ? (parsed as { items: unknown[] }).items
              : parsed && typeof parsed === 'object' && Array.isArray((parsed as { materials?: unknown[] }).materials)
                ? (parsed as { materials: unknown[] }).materials
                : null;
          if (rawItems && rawItems.length > 0) {
            const res = await post<{ inserted?: number; updated?: number }>('/api/career/materials/import', {
              items: rawItems,
            });
            toast.success(`已从 ${jf.name} 导入素材：新增 ${res.inserted ?? 0} 条 / 更新 ${res.updated ?? 0} 条`);
            setRefreshSignal((n) => n + 1);
            emitSummaryRefresh();
          } else {
            setShowJsonImport(true);
            setNotice(`检测到 ${jf.name}：若索引引用外部切片文件，请在下方粘贴其本机完整路径导入。`);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : `读取 ${jf.name} 失败`);
        }
      }
    }

    if (docFiles.length === 0) return;
    const nextQueue: QueuedVaultFile[] = [];
    for (const file of docFiles) {
      let sample = '';
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.md') || lower.endsWith('.txt') || lower.endsWith('.csv')) {
        sample = (await file.text().catch(() => '')).slice(0, 3000);
      }
      nextQueue.push({
        id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        role: classifyVaultFile(file.name, sample),
        sizeLabel: formatBytes(file.size),
      });
    }
    setQueue((prev) => [...prev, ...nextQueue]);
  }, []);

  const commitQueue = async () => {
    if (queue.length === 0) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    let masterImported = 0;
    let verifiedImported = 0;
    let studyImported = 0;
    const warnings: string[] = [];

    try {
      const masters = queue.filter((q) => q.role === 'master_resume');
      const verified = queue.filter((q) => q.role === 'verified_work');
      const study = queue.filter((q) => q.role === 'domain_study');

      for (const item of masters) {
        const form = new FormData();
        form.append('file', item.file);
        form.append('modifiedAt', new Date(item.file.lastModified || Date.now()).toISOString());
        form.append('adopt', 'true');
        form.append('provisionalLatest', 'true');
        await request('/api/career/master/import', { method: 'POST', body: form });
        masterImported += 1;
      }

      if (verified.length > 0) {
        const form = new FormData();
        for (const item of verified) form.append('files', item.file);
        form.append('positioning', 'verified_work');
        const res = await request<{ importedCount?: number; warnings?: string[] }>(
          '/api/career/materials/upload',
          { method: 'POST', body: form },
        );
        verifiedImported += res.importedCount ?? verified.length;
        if (res.warnings?.length) warnings.push(...res.warnings);
      }

      if (study.length > 0) {
        const form = new FormData();
        for (const item of study) form.append('files', item.file);
        form.append('positioning', 'domain_study');
        const res = await request<{ importedCount?: number; warnings?: string[] }>(
          '/api/career/materials/upload',
          { method: 'POST', body: form },
        );
        studyImported += res.importedCount ?? study.length;
        if (res.warnings?.length) warnings.push(...res.warnings);
      }

      const parts = [
        masterImported > 0 ? `简历底稿 ${masterImported} 份` : '',
        verifiedImported > 0 ? `📘 亲历素材 ${verifiedImported} 份` : '',
        studyImported > 0 ? `📙 行业参考 ${studyImported} 份` : '',
      ].filter(Boolean);
      const msg = `已入库：${parts.join('，')}${warnings.length > 0 ? `（提示：${warnings.slice(0, 2).join('；')}）` : ''}`;
      setNotice(msg);
      toast.success(msg);
      setQueue([]);
      setRefreshSignal((n) => n + 1);
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量入库失败');
    } finally {
      setUploading(false);
    }
  };

  const submitPaste = async () => {
    if (!pasteText.trim()) return;
    setSavingPaste(true);
    setError(null);
    setNotice(null);
    try {
      if (pasteRole === 'master_resume') {
        await post('/api/career/master/import', {
          name: pasteTitle.trim() || '粘贴简历底稿.txt',
          text: pasteText.trim(),
          adopt: true,
        });
        toast.success('已解析并合入「① 结构化履历底稿」');
        setNotice('已解析并合入「① 结构化履历底稿」。');
      } else {
        const form = new FormData();
        form.append('positioning', pasteRole);
        if (pasteTitle.trim()) form.append('title', pasteTitle.trim());
        if (pasteOrg.trim()) form.append('org', pasteOrg.trim());
        form.append('text', pasteText.trim());
        await request('/api/career/materials/upload', { method: 'POST', body: form });
        const label = pasteRole === 'verified_work' ? '📘 亲历项目素材' : '📙 行业参考';
        toast.success(`已保存至「${label}」`);
        setNotice(`已保存至「${label}」。`);
      }
      setPasteTitle('');
      setPasteOrg('');
      setPasteText('');
      setShowPaste(false);
      setRefreshSignal((n) => n + 1);
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存粘贴内容失败');
    } finally {
      setSavingPaste(false);
    }
  };

  const submitJsonPath = async () => {
    const trimmed = jsonPath.trim().replace(/^["']|["']$/g, '');
    if (!trimmed) return;
    setImportingJson(true);
    setError(null);
    setNotice(null);
    try {
      const res = await post<{ inserted?: number; updated?: number; skipped?: number }>(
        '/api/career/materials/import',
        { filePath: trimmed },
      );
      const msg = `JSON 素材包导入完成：新增 ${res.inserted ?? 0} 条，更新 ${res.updated ?? 0} 条`;
      toast.success(msg);
      setNotice(msg);
      setJsonPath('');
      setShowJsonImport(false);
      setRefreshSignal((n) => n + 1);
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入 JSON 索引失败');
    } finally {
      setImportingJson(false);
    }
  };

  const toggleMaterialRole = async (m: ReferenceMaterialView) => {
    const nextPos: MaterialPositioning =
      m.positioning === 'domain_study' ? 'verified_work' : 'domain_study';
    setBusyId(m.id);
    try {
      await patch(`/api/career/materials/${m.id}`, { positioning: nextPos });
      toast.success(
        nextPos === 'verified_work' ? '已切换为 📘 亲历项目素材' : '已切换为 📙 行业参考',
      );
      await loadPool();
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换素材角色失败');
    } finally {
      setBusyId(null);
    }
  };

  const deleteMaterial = async (m: ReferenceMaterialView) => {
    setBusyId(m.id);
    try {
      await del(`/api/career/materials/${m.id}`);
      toast.success(`已删除素材：${m.title}`);
      await loadPool();
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除素材失败');
    } finally {
      setBusyId(null);
    }
  };

  const allMaterials = useMemo(() => pool?.items ?? [], [pool?.items]);
  const visibleMaterials = useMemo(() => {
    if (roleFilter === 'all') return allMaterials;
    return allMaterials.filter((m) => m.positioning === roleFilter);
  }, [allMaterials, roleFilter]);

  const counts = useMemo(() => {
    let verified = 0;
    let study = 0;
    for (const m of allMaterials) {
      if (m.positioning === 'domain_study') study += 1;
      else verified += 1;
    }
    return {
      totalMaterials: pool?.total ?? allMaterials.length,
      verified,
      study,
    };
  }, [allMaterials, pool?.total]);

  return (
    <div className="space-y-6">
      {/* Header & Unified Dropzone */}
      <section className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-foreground">
                A · 个人资料库
              </h1>
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                履历底稿 {masterFactCount} 条
              </span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                素材库 {counts.totalMaterials} 份
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              把已有简历、亲历项目文档（周报/方案/PRD/PPT/数据表）和行业参考资料一次性导入这里；AI 在 C 区定制简历时会自动通读并甄选核心素材。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={showPaste ? 'secondary' : 'outline'}
              onClick={() => {
                setShowPaste((v) => !v);
                setShowJsonImport(false);
              }}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              粘贴文字入库
            </Button>
            <Button
              size="sm"
              variant={showJsonImport ? 'secondary' : 'outline'}
              onClick={() => {
                setShowJsonImport((v) => !v);
                setShowPaste(false);
              }}
            >
              <FileJson className="mr-1 h-3.5 w-3.5" />
              导入 .json 素材包
            </Button>
          </div>
        </div>

        {/* Drag & Drop Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files?.length) {
              void enqueueFiles(e.dataTransfer.files);
            }
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
            dragOver
              ? 'border-brand bg-brand/5'
              : 'border-border/80 bg-muted/25 hover:border-foreground/30 hover:bg-muted/40'
          }`}
        >
          <Upload className="h-6 w-6 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium text-foreground">
            拖拽或点击批量上传文件（支持 .docx / .pdf / .pptx / .xlsx / .md / .txt / .json）
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            系统自动识别为「简历底稿」「📘 亲历项目素材」或「📙 行业参考」，入库前可一键点按标签纠偏
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".docx,.pdf,.pptx,.xlsx,.md,.txt,.json"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void enqueueFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />
        </div>

        {/* Staged Upload Queue */}
        {queue.length > 0 && (
          <div className="mt-4 space-y-2 rounded-lg border border-border bg-muted/30 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                待入库文件（{queue.length} 份 · 点击分类标签可切换归属）
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={uploading}
                  onClick={() => setQueue([])}
                >
                  清空队列
                </Button>
                <Button
                  size="xs"
                  disabled={uploading}
                  onClick={() => void commitQueue()}
                  className="bg-brand text-brand-foreground hover:bg-brand-hover"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      解析入库中…
                    </>
                  ) : (
                    <>
                      <Check className="mr-1 h-3.5 w-3.5" />
                      一键全部入库 ({queue.length})
                    </>
                  )}
                </Button>
              </div>
            </div>
            <div className="space-y-1.5">
              {queue.map((item) => {
                const meta = ROLE_META[item.role];
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-3 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium text-foreground">{item.file.name}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {item.sizeLabel}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        title={meta.desc}
                        onClick={() =>
                          setQueue((prev) =>
                            prev.map((q) =>
                              q.id === item.id ? { ...q, role: nextRole(q.role) } : q,
                            ),
                          )
                        }
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-85 ${meta.badgeClass}`}
                      >
                        {meta.label} ↻
                      </button>
                      <button
                        type="button"
                        aria-label="移除待上传文件"
                        onClick={() =>
                          setQueue((prev) => prev.filter((q) => q.id !== item.id))
                        }
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Paste Text Form */}
        {showPaste && (
          <div className="mt-4 space-y-3 rounded-lg border border-border bg-muted/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">直接粘贴文字入库</span>
              <div className="flex flex-wrap gap-1.5">
                {(['master_resume', 'verified_work', 'domain_study'] as VaultUploadRole[]).map(
                  (r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setPasteRole(r)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                        pasteRole === r
                          ? ROLE_META[r].badgeClass
                          : 'border-border bg-background text-muted-foreground'
                      }`}
                    >
                      {ROLE_META[r].label}
                    </button>
                  ),
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={pasteTitle}
                onChange={(e) => setPasteTitle(e.target.value)}
                placeholder={
                  pasteRole === 'master_resume'
                    ? '版本名称（如：产品经理底稿 v2）'
                    : '素材标题（如：中台权限重构方案复盘）'
                }
                className="rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground"
              />
              {pasteRole !== 'master_resume' && (
                <input
                  type="text"
                  value={pasteOrg}
                  onChange={(e) => setPasteOrg(e.target.value)}
                  placeholder="关联公司 / 来源（选填）"
                  className="rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground"
                />
              )}
            </div>
            <textarea
              rows={5}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={
                pasteRole === 'master_resume'
                  ? '粘贴完整或部分简历文本，系统会自动拆分为结构化条款并识别数字/时间冲突…'
                  : '粘贴项目复盘、方案笔记、指标分析或行业资料全文…'
              }
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground"
            />
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="ghost" onClick={() => setShowPaste(false)}>
                取消
              </Button>
              <Button
                size="xs"
                disabled={savingPaste || !pasteText.trim()}
                onClick={() => void submitPaste()}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                {savingPaste ? '保存中…' : '确认入库'}
              </Button>
            </div>
          </div>
        )}

        {/* JSON Index Import */}
        {showJsonImport && (
          <div className="mt-4 space-y-2 rounded-lg border border-border bg-muted/30 p-4 text-xs">
            <div className="font-semibold text-foreground">
              从本机 .json 素材索引包批量导入（兼容豆包导出工作台索引包）
            </div>
            <p className="text-muted-foreground">
              输入本机 `.json` 索引文件完整路径（如 `C:\...\doubao_materials_index.json`），或直接把 `.json` 文件拖入上方虚线框。
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={jsonPath}
                onChange={(e) => setJsonPath(e.target.value)}
                placeholder="例如：C:\Users\...\工作台素材导入包\doubao_materials_index.json"
                className="min-w-[260px] flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground"
              />
              <Button
                size="xs"
                disabled={importingJson || !jsonPath.trim()}
                onClick={() => void submitJsonPath()}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                {importingJson ? '导入中…' : '立即导入'}
              </Button>
            </div>
          </div>
        )}
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {/* View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-border bg-card p-1 text-xs">
          {(
            [
              { id: 'all', label: '全部同屏浏览', icon: Layers },
              { id: 'master', label: `① 结构化履历底稿 (${masterFactCount})`, icon: Briefcase },
              { id: 'materials', label: `② 项目与行业素材库 (${counts.totalMaterials})`, icon: BookOpen },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setZone(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                  zone === item.id
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-muted-foreground">
          硬锚点（教育/公司/在职时间/职位）将由 AI 100% 锁死，其余内容可在 C 区自由重构
        </span>
      </div>

      {/* Zone 1: Structured Master Resume */}
      {(zone !== 'materials' || keepEditor) && (
        <div hidden={zone === 'materials'} inert={zone === 'materials'}>
          <MasterPage embeddedInVault active={active && zone !== 'materials'}
            profileConfigured={profileConfigured} hasCareerJobs={hasCareerJobs} />
        </div>
      )}

      {/* Zone 2: Unified Materials Pool */}
      {(zone === 'all' || zone === 'materials') && (
        <section className="space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                ② 项目与行业素材库（{counts.totalMaterials} 份）
              </h2>
              <p className="text-xs text-muted-foreground">
                无需手工绑定或逐条打标；在 C 区面向岗位写简历时，AI 会自动跨素材合成经历并区分亲历/参考边界。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={poolSearch}
                  onChange={(e) => {
                    setPoolSearch(e.target.value);
                    setPoolOffset(0);
                  }}
                  placeholder="搜索素材标题、要点或正文…"
                  className="h-8 w-56 rounded-md border border-border bg-background pr-3 pl-8 text-xs text-foreground"
                />
              </div>
              <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
                {(
                  [
                    { id: 'all', label: `全部 (${allMaterials.length})` },
                    { id: 'verified_work', label: `📘 亲历 (${counts.verified})` },
                    { id: 'domain_study', label: `📙 参考 (${counts.study})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setRoleFilter(f.id)}
                    className={`rounded px-2.5 py-1 font-medium ${
                      roleFilter === f.id
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {loadingPool && allMaterials.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
              正在加载素材库…
            </div>
          ) : visibleMaterials.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground">
              暂无符合条件的素材。可直接拖拽项目复盘、方案、PPT 或行业资料到上方虚线框入库。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {visibleMaterials.map((m) => {
                const badge = MATERIAL_ROLE_BADGE[m.positioning] ?? MATERIAL_ROLE_BADGE.verified_work;
                const snippet = m.summary || m.contentSnippet || '暂无摘要，点击查看详情阅读全文。';
                return (
                  <div
                    key={m.id}
                    className="flex flex-col justify-between rounded-lg border border-border/80 bg-background p-3.5 transition-colors hover:border-foreground/25"
                  >
                    <div>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.badgeClass}`}
                            >
                              {badge.icon} {badge.shortLabel}
                            </span>
                            {m.org && (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                {m.org}
                              </span>
                            )}
                            {m.category && (
                              <span className="text-[11px] text-muted-foreground">{m.category}</span>
                            )}
                          </div>
                          <h3 className="mt-1.5 truncate text-sm font-semibold text-foreground">
                            {m.title}
                          </h3>
                        </div>
                      </div>
                      <p className="mt-1.5 line-clamp-3 text-xs leading-5 text-muted-foreground">
                        {snippet}
                      </p>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
                      <span className="text-[11px] text-muted-foreground">
                        {m.summary || m.contentSnippet
                          ? `摘要 ${(m.summary || m.contentSnippet).length} 字`
                          : '索引条目'}
                        {m.pmTracks.length > 0 ? ` · ${m.pmTracks.slice(0, 2).join(' / ')}` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === m.id}
                          onClick={() => void toggleMaterialRole(m)}
                          className="rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                        >
                          {m.positioning === 'domain_study' ? '设为📘亲历' : '设为📙参考'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDetailMaterial(m);
                            setDetailOpen(true);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                        >
                          <FolderOpen className="h-3 w-3" />
                          详情
                        </button>
                        <button
                          type="button"
                          disabled={busyId === m.id}
                          aria-label={`删除 ${m.title}`}
                          onClick={() => void deleteMaterial(m)}
                          className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {(pool?.total ?? 0) > 60 && (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span>
                第 {Math.floor(poolOffset / 60) + 1} 页 · 共 {pool?.total ?? 0} 条
              </span>
              <div className="flex gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={poolOffset === 0}
                  onClick={() => setPoolOffset((p) => Math.max(0, p - 60))}
                >
                  上一页
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={poolOffset + 60 >= (pool?.total ?? 0)}
                  onClick={() => setPoolOffset((p) => p + 60)}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      <MaterialDetailDrawer
        open={detailOpen}
        material={detailMaterial}
        onClose={() => setDetailOpen(false)}
        onUpdated={(updated) => {
          setDetailMaterial(updated);
          void loadPool();
        }}
      />
    </div>
  );
}
