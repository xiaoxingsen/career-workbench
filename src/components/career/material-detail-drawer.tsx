'use client';

import { useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, ExternalLink, FileText, FolderOpen, Sparkles, X } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { MaterialExperienceModal } from './material-experience-modal';
import { emitSummaryRefresh } from './use-dirty-guard';
import { patch, post, request } from '@/lib/career/client';
import {
  MATERIAL_POSITIONING_META,
  MATERIAL_ROLE_BADGE,
  MATERIAL_STATUS_META,
  type MaterialPositioning,
  type MaterialStatus,
  type ReferenceMaterialView,
} from '@/lib/career/materials-types';
import type { Fact } from '@/lib/career/types';

const BASE_DIR_STORAGE_KEY = 'career_materials_base_dir';

interface MaterialDetailDrawerProps {
  open: boolean;
  material?: ReferenceMaterialView | null;
  materialId?: string | null;
  onClose: () => void;
  onUpdated?: (updated: ReferenceMaterialView) => void;
  onSendToLearn?: (material: ReferenceMaterialView) => Promise<void>;
  onOpenInternalize?: (material: ReferenceMaterialView) => void;
}

export function MaterialDetailDrawer({
  open,
  material,
  materialId,
  onClose,
  onUpdated,
  onSendToLearn,
  onOpenInternalize,
}: MaterialDetailDrawerProps) {
  const [current, setCurrent] = useState<ReferenceMaterialView | null>(material ?? null);
  const [loading, setLoading] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [masterGroups, setMasterGroups] = useState<string[]>([]);
  const [baseDir, setBaseDir] = useState<string>('');
  const [hasDesktopFileApi, setHasDesktopFileApi] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsBaseDir, setNeedsBaseDir] = useState(false);
  const [expModalOpen, setExpModalOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    setError(null);
    setNeedsBaseDir(false);

    const jadeApi = typeof window !== 'undefined' ? window.jade : undefined;
    setHasDesktopFileApi(Boolean(jadeApi?.openMaterialFile));

    const stored =
      typeof window !== 'undefined' ? window.localStorage.getItem(BASE_DIR_STORAGE_KEY) ?? '' : '';
    if (stored) setBaseDir(stored);
    if (jadeApi?.getSettings) {
      void jadeApi
        .getSettings()
        .then((s) => {
          const fromSettings =
            s && typeof s === 'object' && 'materialsBaseDir' in s && typeof s.materialsBaseDir === 'string'
              ? s.materialsBaseDir
              : '';
          if (fromSettings) {
            setBaseDir(fromSettings);
            try {
              window.localStorage.setItem(BASE_DIR_STORAGE_KEY, fromSettings);
            } catch {}
          }
        })
        .catch(() => {});
    }
    request<{ facts?: Fact[] }>('/api/career/master')
      .then((res) => {
        if (!Array.isArray(res?.facts)) return;
        const groups = Array.from(
          new Set(
            res.facts
              .filter(
                (f) =>
                  !f.archived &&
                  !['基本信息', '个人简介', '专业技能', '证书', '补充说明', '求职意向'].includes(f.section) &&
                  Boolean(f.group?.trim()),
              )
              .map((f) => f.group.trim()),
          ),
        );
        setMasterGroups(groups);
      })
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (material) {
      setCurrent(material);
      setNotesDraft(material.learningNotes ?? '');
      return;
    }
    const targetId = materialId?.trim();
    if (!targetId) {
      setCurrent(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setCurrent(null);
    request<ReferenceMaterialView>(`/api/career/materials/${encodeURIComponent(targetId)}`)
      .then((res) => {
        if (cancelled) return;
        setCurrent(res);
        setNotesDraft(res.learningNotes ?? '');
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : '加载素材详情失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, material, materialId]);

  if (!open) return null;

  async function refreshCurrent(id: string) {
    const fresh = await request<ReferenceMaterialView>(`/api/career/materials/${encodeURIComponent(id)}`);
    setCurrent(fresh);
    setNotesDraft(fresh.learningNotes ?? '');
    onUpdated?.(fresh);
    return fresh;
  }

  async function saveNotes() {
    if (!current) return;
    setBusyKey('notes');
    setError(null);
    setNotice(null);
    try {
      const updated = await patch<ReferenceMaterialView>(`/api/career/materials/${current.id}`, {
        learningNotes: notesDraft,
      });
      setCurrent(updated);
      setNotice('已保存学习笔记');
      onUpdated?.(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存学习笔记失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function updateStatus(status: MaterialStatus) {
    if (!current) return;
    setBusyKey(`status:${status}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await patch<ReferenceMaterialView>(`/api/career/materials/${current.id}`, {
        status,
      });
      setCurrent(updated);
      setNotice(`已切换状态为「${MATERIAL_STATUS_META[status].label}」`);
      onUpdated?.(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新素材状态失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function updatePositioning(positioning: MaterialPositioning) {
    if (!current) return;
    setBusyKey(`pos:${positioning}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await patch<ReferenceMaterialView>(`/api/career/materials/${current.id}`, {
        positioning,
      });
      setCurrent(updated);
      setNotice(`已切换素材角色为「${MATERIAL_ROLE_BADGE[positioning]?.label ?? positioning}」`);
      onUpdated?.(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新素材角色失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleLinkedGroup(groupName: string) {
    if (!current) return;
    const exists = current.linkedGroups.includes(groupName);
    const nextGroups = exists
      ? current.linkedGroups.filter((g) => g !== groupName)
      : [...current.linkedGroups, groupName];
    setBusyKey(`grp:${groupName}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await patch<ReferenceMaterialView>(`/api/career/materials/${current.id}`, {
        linkedGroups: nextGroups,
      });
      setCurrent(updated);
      setNotice(exists ? `已从经历「${groupName}」解绑` : `已挂载到母简历经历「${groupName}」`);
      onUpdated?.(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '挂载经历组失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePickBaseDir(autoRetryMode?: 'open' | 'reveal') {
    const pick = window.jade?.pickDirectory;
    if (!pick) return;
    setBusyKey('pick-dir');
    setError(null);
    try {
      const res = await pick();
      if (!res?.path) return;
      setBaseDir(res.path);
      setNeedsBaseDir(false);
      try {
        window.localStorage.setItem(BASE_DIR_STORAGE_KEY, res.path);
      } catch {}
      setNotice(`已设置素材根目录：${res.path}`);
      if (autoRetryMode && current?.relPath) {
        await handleOpenFile(autoRetryMode, res.path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '选择根目录失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleOpenFile(mode: 'open' | 'reveal', overrideBaseDir?: string) {
    if (!current?.relPath) return;
    const openApi = window.jade?.openMaterialFile;
    if (!openApi) return;
    setBusyKey(`file:${mode}`);
    setError(null);
    setNotice(null);
    setNeedsBaseDir(false);
    try {
      const res = await openApi({
        relPath: current.relPath,
        baseDir: overrideBaseDir ?? (baseDir || null),
        mode,
      });
      if (!res.ok) {
        if (res.needsBaseDir) setNeedsBaseDir(true);
        setError(res.error || '打开本地文件失败');
        return;
      }
      setNotice(
        mode === 'reveal'
          ? `已在资源管理器定位：${res.resolvedPath ?? current.relPath}`
          : `已调用系统打开：${res.resolvedPath ?? current.relPath}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '打开本地文件失败');
    } finally {
      setBusyKey(null);
    }
  }

  async function copyRelPath() {
    if (!current?.relPath || typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(current.relPath);
    setNotice('已复制原文件相对路径到剪贴板');
  }

  async function handleLearnClick() {
    if (!current) return;
    setBusyKey('learn');
    setError(null);
    setNotice(null);
    try {
      if (onSendToLearn) {
        await onSendToLearn(current);
        await refreshCurrent(current.id);
      } else {
        const res = await post<{ skillName: string }>(
          `/api/career/materials/${current.id}/learn`,
          { generatePlan: false },
        );
        await refreshCurrent(current.id);
        setNotice(
          `已将「${res.skillName}」送入「技能成长」（已生成三步业务拆解清单，未消耗 AI 额度；如需 AI 深度建议可在技能成长页按需点击生成）。`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入技能学习失败');
    } finally {
      setBusyKey(null);
    }
  }

  const stMeta = current ? MATERIAL_STATUS_META[current.status] : null;
  const posMeta =
    current && current.positioning !== 'unassigned'
      ? MATERIAL_POSITIONING_META[current.positioning]
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l border-border bg-card text-card-foreground shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {stMeta && (
                <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${stMeta.badgeClass}`}>
                  {stMeta.label}
                </span>
              )}
              {posMeta && current && (
                <span className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200">
                  {MATERIAL_ROLE_BADGE[current.positioning].label || posMeta.label}
                </span>
              )}
              {current && (
                <span className="rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                  参考价值 {current.valueScore}
                </span>
              )}
            </div>
            <h2 className="text-base font-semibold leading-snug text-foreground">
              {current?.title ?? (loading ? '正在加载素材详情…' : '未找到素材')}
            </h2>
            {current && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>{current.sourceGroup}</span>
                {current.category && <span>· {current.category}</span>}
                {current.org && <span>· {current.org}</span>}
                {current.materialDate && <span>· {current.materialDate}</span>}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭素材详情抽屉"
            className="rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
          {error && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
              <span>{error}</span>
              {needsBaseDir && hasDesktopFileApi && (
                <button
                  type="button"
                  onClick={() => void handlePickBaseDir('open')}
                  className="rounded border border-rose-300 bg-background px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:text-rose-200"
                >
                  立即选择根目录
                </button>
              )}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {loading ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
              正在读取完整素材信息…
            </div>
          ) : !current ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
              未找到对应的素材记录。
            </div>
          ) : (
            <>
              {/* Tracks & Domains */}
              {(current.pmTracks.length > 0 || current.domains.length > 0) && (
                <div className="flex flex-wrap gap-1.5">
                  {current.pmTracks.map((t) => (
                    <span
                      key={`track-${t}`}
                      className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[11px] font-medium text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
                    >
                      方向：{t}
                    </span>
                  ))}
                  {current.domains.map((d) => (
                    <span
                      key={`dom-${d}`}
                      className="rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] text-muted-foreground"
                    >
                      {d}
                    </span>
                  ))}
                </div>
              )}

              {/* Positioning & Master Experience Group Binding */}
              <div className="space-y-2.5 rounded-xl border border-border bg-muted/25 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">双角色定位与母简历经历组挂载</span>
                  <span className="text-[11px] text-muted-foreground">
                    已绑定经历组后，AI 优化与岗位精修将自动预挂载并按需切片
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['verified_work', 'domain_study', 'portfolio_case'] as MaterialPositioning[]).map((pos) => {
                    const active = current.positioning === pos;
                    return (
                      <button
                        key={pos}
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void updatePositioning(pos)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                          active
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-border bg-background text-foreground hover:bg-accent'
                        }`}
                      >
                        {MATERIAL_ROLE_BADGE[pos].label}
                      </button>
                    );
                  })}
                </div>
                {masterGroups.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      挂载到母简历经历组（已选 {current.linkedGroups.length} 个）：
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {masterGroups.map((grp) => {
                        const checked = current.linkedGroups.includes(grp);
                        return (
                          <button
                            key={grp}
                            type="button"
                            disabled={Boolean(busyKey)}
                            onClick={() => void toggleLinkedGroup(grp)}
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                              checked
                                ? 'border-sky-600 bg-sky-600 text-white'
                                : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                            }`}
                          >
                            {checked ? '✓ ' : '+ '}
                            {grp}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Cross-module Links when already connected */}
              {(current.linkedSkillId || current.linkedFactId) && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs dark:border-emerald-900 dark:bg-emerald-950/35">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300" />
                  <span className="font-medium text-emerald-900 dark:text-emerald-100">已建立工作台串联：</span>
                  {current.linkedSkillId && (
                    <Link
                      href={`/career/growth?skill=${encodeURIComponent(current.linkedSkillId)}`}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-background px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:text-emerald-200"
                    >
                      查看技能成长卡片
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                  {current.linkedFactId && (
                    <Link
                      href={`/career/master?fact=${encodeURIComponent(current.linkedFactId)}`}
                      className="inline-flex items-center gap-1 rounded-md border border-indigo-300 bg-background px-2.5 py-1 text-xs font-medium text-indigo-800 hover:bg-indigo-50 dark:border-indigo-800 dark:text-indigo-200"
                    >
                      定位母简历对应条目
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              )}

              {/* Full Summary */}
              <div className="space-y-1.5 rounded-xl border border-border bg-background p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>完整业务摘要与背景</span>
                </div>
                <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                  {current.summary || '（该索引记录暂未附带摘要说明，可通过下方原文件路径打开原始文档查看正文。）'}
                </p>
              </div>

              {/* Content Snippet */}
              {current.contentSnippet && (
                <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>正文核心片段</span>
                  </div>
                  <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                    {current.contentSnippet}
                  </pre>
                </div>
              )}

              {/* Local file / relPath actions */}
              {current.relPath && (
                <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">本机原始文件定位</span>
                    {baseDir && (
                      <span className="truncate text-[11px] text-muted-foreground max-w-xs" title={baseDir}>
                        根目录：{baseDir}
                      </span>
                    )}
                  </div>
                  <div className="break-all rounded border border-border bg-background px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                    {current.relPath}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {hasDesktopFileApi ? (
                      <>
                        <button
                          type="button"
                          disabled={busyKey === 'file:open'}
                          onClick={() => void handleOpenFile('open')}
                          className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          {busyKey === 'file:open' ? '正在打开…' : '打开原文件'}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === 'file:reveal'}
                          onClick={() => void handleOpenFile('reveal')}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          打开所在文件夹
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === 'pick-dir'}
                          onClick={() => void handlePickBaseDir()}
                          className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          {baseDir ? '更换素材根目录' : '设置素材根目录'}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void copyRelPath()}
                          className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
                        >
                          复制文件路径
                        </button>
                        <span className="text-[11px] text-muted-foreground">
                          浏览器预览模式无法直接唤起本地程序，桌面端支持一键打开原文件。
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Learning Notes Editor */}
              <div className="space-y-2 rounded-xl border border-border bg-background p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">个人拆解与学习笔记</span>
                  <span className="text-[11px] text-muted-foreground">
                    转化入稿时会自动带入这里沉淀的理解边界
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  placeholder="记录你对该案例业务流、指标口径、人工护栏的拆解总结（建议脱敏编写）…"
                  className="w-full rounded-lg border border-border bg-background p-2.5 text-xs leading-relaxed text-foreground"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {current.status !== 'shortlisted' && (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void updateStatus('shortlisted')}
                        className="rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                      >
                        设为备选
                      </button>
                    )}
                    {current.status !== 'archived' ? (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void updateStatus('archived')}
                        className="rounded border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        归档
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void updateStatus('pool')}
                        className="rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                      >
                        恢复素材池
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busyKey === 'notes'}
                    onClick={() => void saveNotes()}
                    className="rounded-lg border border-border bg-muted/60 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
                  >
                    {busyKey === 'notes' ? '保存中…' : '保存学习笔记'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        {current && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-5 py-3">
            <div className="text-[11px] text-muted-foreground">
              将生成三步业务拆解清单入库「技能成长」（不消耗 AI 额度，可在技能成长页按需生成 AI 建议）
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setExpModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
              >
                <Sparkles className="h-3.5 w-3.5" />
                生成全新经历
              </button>
              <button
                type="button"
                disabled={busyKey === 'learn'}
                onClick={() => void handleLearnClick()}
                className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
              >
                {busyKey === 'learn' ? '生成中…' : current.linkedSkillId ? '更新技能学习' : '加入技能学习'}
              </button>
              {onOpenInternalize ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenInternalize(current);
                  }}
                  className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
                >
                  已学透 · 转化入稿
                </button>
              ) : (
                <Link
                  href={`/career/materials?mat=${encodeURIComponent(current.id)}&internalize=1`}
                  onClick={onClose}
                  className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
                >
                  去方向与素材页转化入稿 →
                </Link>
              )}
            </div>
          </div>
        )}
      </div>

      {current && (
        <MaterialExperienceModal
          open={expModalOpen}
          onClose={() => setExpModalOpen(false)}
          mode="master"
          defaultMaterialIds={[current.id]}
          onCompleted={async (msg) => {
            setNotice(msg);
            await refreshCurrent(current.id);
            emitSummaryRefresh();
          }}
        />
      )}
    </div>
  );
}
