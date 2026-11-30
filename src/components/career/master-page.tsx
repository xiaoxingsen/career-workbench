'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Notice } from './notice';
import { CONFLICT_TYPE, Sources, StatusBadge } from './sources';
import { ExperienceOptimizer } from './experience-optimizer';
import { MasterExportModal } from './master-export-modal';
import { EDITED_NOTE } from '@/lib/career/types';
import { downloadMasterBackup, post, put, request } from '@/lib/career/client';
import type { Conflict, Fact } from '@/lib/career/types';

/**
 * 母简历: one readable master résumé. Import old material, write and change
 * paragraphs, see where each came from, settle conflicts in one place.
 */

interface MasterRow {
  revision: number;
  facts: Fact[];
  conflicts: Conflict[];
  note: string;
  createdAt: string;
}

interface ImportItem {
  name: string;
  file?: File;
  text?: string;
  modifiedAt?: string;
  count: number;
  warnings: string[];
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
  const fileInput = useRef<HTMLInputElement>(null);
  /** The backup file picker: same page, separate input, because the two imports mean different things. */
  const restoreInput = useRef<HTMLInputElement>(null);
  const [pasted, setPasted] = useState('');
  const [queue, setQueue] = useState<ImportItem[]>([]);
  const [adopt, setAdopt] = useState(true);
  // What the chosen files are. A 使用说明 read as a résumé invents a person out
  // of its table of contents; the context tells the reader which rules apply.
  const [context, setContext] = useState<'resume' | 'project'>('resume');
  const [provisionalLatest, setProvisionalLatest] = useState(true);

  const load = useCallback(async () => {
    try {
      setMaster((await request<MasterRow | null>('/api/career/master')) ?? null);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取母简历失败');
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** One save, one revision. The page then shows what the server stored. */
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
        items.push({ name: file.name, file, modifiedAt: new Date(file.lastModified).toISOString(), count: preview.facts.length, warnings: preview.warnings });
      } catch (err) {
        items.push({ name: file.name, file, count: 0, warnings: [err instanceof Error ? err.message : '无法读取'] });
      }
    }
    setQueue(items);
    setBusy(false);
  };

  const previewPasted = async () => {
    if (!pasted.trim()) return;
    setBusy(true);
    setError('');
    try {
      const preview = await post<{ facts: Fact[]; warnings: string[] }>('/api/career/master/preview', { name: '手工粘贴', text: pasted, context });
      setQueue([{ name: '手工粘贴', text: pasted, count: preview.facts.length, warnings: preview.warnings }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法读取');
    } finally {
      setBusy(false);
    }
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
        const result = item.file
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
      const name = await downloadMasterBackup(scope);
      setMessage(`已导出 ${name}。请把它存到本机之外（网盘、U 盘或另一台机器），重装后再导入（不含模型密钥与本机绝对路径）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      setBusy(false);
    }
  };

  const restoreBackup = async (file: File) => {
    setBusy(true);
    setError('');
    try {
      const payload = JSON.parse(await file.text()) as Record<string, unknown>;
      const isBundle = payload?.format === 'career-workbench/bundle';
      const scope: 'master' | 'all' =
        isBundle &&
        window.confirm(
          '检测到这是「工作台全量备份」（含母简历、目标岗位、草稿、定稿、投递台账与技能成长）。\n\n点「确定」恢复全部工作台数据；点「取消」则仅恢复母简历历史。',
        )
          ? 'all'
          : 'master';
      const send = (replace: boolean) =>
        post<{ message: string }>('/api/career/master/restore', { exchange: payload, replace, scope });
      let result: { message: string };
      try {
        result = await send(false);
      } catch (err) {
        const typed = err as Error & { status?: number };
        if (typed.status !== 409) throw err;
        const local = master ? `\n这台机器上现在是第 ${master.revision} 次修订、${master.facts.length} 段。` : '';
        const label = scope === 'all' ? '全部工作台数据' : '现有母简历';
        const confirmed = window.confirm(`${typed.message}${local}\n\n恢复会用备份替换${label}，且无法撤销。确定继续吗？`);
        if (!confirmed) {
          setMessage('已取消恢复，原有数据没有改动。');
          return;
        }
        result = await send(true);
      }
      setMessage(result.message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败，现有数据没有改动');
    } finally {
      setBusy(false);
      if (restoreInput.current) restoreInput.current.value = '';
    }
  };

  const visible = useMemo(() => (master?.facts ?? []).filter((fact) => !fact.archived), [master]);
  const hidden = useMemo(() => (master?.facts ?? []).filter((fact) => fact.archived), [master]);
  const openConflicts = master?.conflicts.filter((conflict) => !conflict.chosenFactId) ?? [];
  const settled = master?.conflicts.filter((conflict) => conflict.chosenFactId) ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-foreground">母简历</h1>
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
          <Button size="sm" onClick={() => setExportOpen(true)} disabled={busy || !master}>
            导出简历
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportBackup('bundle')} disabled={busy || !master}>
            全量备份
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportBackup('master')} disabled={busy || !master}>
            备份母简历
          </Button>
          <Button variant="outline" size="sm" onClick={() => restoreInput.current?.click()} disabled={busy}>
            导入恢复
          </Button>
          <input
            ref={restoreInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void restoreBackup(file);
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
            <Textarea value={pasted} onChange={(event) => setPasted(event.target.value)} rows={5} placeholder={'每行一段。可用 # 标出章节（如 # 工作经历），## 标出一段经历，行首 - 表示要点。'} />
            <Button variant="outline" size="sm" disabled={busy || !pasted.trim()} onClick={() => void previewPasted()}>
              预览
            </Button>
          </div>
        </details>
        {queue.length > 0 && (
          <div className="mt-4 space-y-2 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900">
            <p className="text-sm text-zinc-700 dark:text-zinc-300">导入前请核对：以下内容确认后才会写进母简历。</p>
            {queue.map((item) => (
              <div key={item.name} className="text-sm">
                <span className="font-medium text-zinc-900 dark:text-zinc-100">{item.name}</span>
                <span className="text-zinc-500"> · 识别出 {item.count} 段</span>
                {item.warnings.length > 0 && <div className="text-amber-700 dark:text-amber-400">{item.warnings.join('；')}</div>}
              </div>
            ))}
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

      {master && (
        <>
          {(openConflicts.length > 0 || settled.length > 0) && (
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

          <section className="space-y-5">
            {SECTIONS.filter((section) => visible.some((fact) => fact.section === section) || !FLAT.has(section)).map((section) => (
              <div key={section}>
                <h2 className="mb-2 border-b border-zinc-200 pb-1 text-sm font-semibold tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">{section}</h2>
                <FactList
                  facts={visible.filter((fact) => fact.section === section)}
                  flat={FLAT.has(section) || section === '基本信息'}
                  expanded={expanded}
                  edit={edit}
                  onExpand={setExpanded}
                  onEdit={setEdit}
                  onCancel={() => setEdit(null)}
                  onSave={async (id, text) => {
                    await change(id, { text, confirmed: true, provisional: false, note: EDITED_NOTE }, `修改段落：${text.slice(0, 30)}`);
                    setEdit(null);
                  }}
                  onToggleConfirm={(fact) => void change(fact.id, { confirmed: !fact.confirmed, provisional: false }, fact.confirmed ? `标为待核实：${fact.text.slice(0, 30)}` : `确认段落：${fact.text.slice(0, 30)}`)}
                  onHide={(fact) => void change(fact.id, { archived: true }, `隐藏段落：${fact.text.slice(0, 30)}`)}
                />
              </div>
            ))}
          </section>

          <AddParagraph
            groups={[...new Set(visible.map((fact) => fact.group))].filter((group) => !FLAT.has(group))}
            revision={master.revision}
            disabled={busy}
            onAdded={async () => {
              await load();
            }}
          />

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

function FactList(props: {
  facts: Fact[];
  flat: boolean;
  expanded: string | null;
  edit: { id: string; text: string } | null;
  onExpand: (id: string | null) => void;
  onEdit: (edit: { id: string; text: string } | null) => void;
  onCancel: () => void;
  onSave: (id: string, text: string) => Promise<void>;
  onToggleConfirm: (fact: Fact) => void;
  onHide: (fact: Fact) => void;
}) {
  const { facts, flat } = props;
  if (facts.length === 0) return <p className="px-2 py-1 text-sm text-zinc-400">（暂无内容）</p>;
  let lastGroup = '';
  return (
    <div className="divide-y divide-zinc-100 dark:divide-zinc-900">
      {facts.map((fact) => {
        const heading = !flat && fact.group !== lastGroup && fact.kind !== 'header' ? fact.group : '';
        if (!flat) lastGroup = fact.group;
        return (
          <div key={fact.id} className="px-2 py-1">
            {heading && <div className="pt-1 text-xs font-medium text-zinc-400">{heading}</div>}
            <FactRow fact={fact} {...props} />
          </div>
        );
      })}
    </div>
  );
}

function FactRow({ fact, expanded, edit, onExpand, onEdit, onSave, onToggleConfirm, onHide }: { fact: Fact } & Omit<Parameters<typeof FactList>[0], 'facts' | 'flat' | 'onCancel'>) {
  const [saving, setSaving] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const open = expanded === fact.id;
  const editing = edit?.id === fact.id;
  return (
    <div className={`group rounded-md px-2 py-1.5 ${fact.kind === 'header' ? 'font-medium text-zinc-900 dark:text-zinc-100' : 'text-zinc-800 dark:text-zinc-200'}`}>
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
              <Button
                size="xs"
                variant="outline"
                onClick={() => setOptimizing((v) => !v)}
              >
                AI 去味优化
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
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <span className={fact.kind === 'field' ? 'text-sm' : fact.kind === 'bullet' ? 'text-sm leading-6' : 'text-sm'}>{fact.text}</span>
              {(fact.provisional || (fact.note && fact.note !== '既有简历原文')) && <span className="ml-2 text-xs text-zinc-400">{fact.note}</span>}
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
                  title="多风格 AI 去味优化"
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

function AddParagraph({ groups, revision, disabled, onAdded }: { groups: string[]; revision: number; disabled: boolean; onAdded: () => Promise<void> }) {
  const [section, setSection] = useState('工作经历');
  const [group, setGroup] = useState('');
  const [kind, setKind] = useState<'bullet' | 'header'>('bullet');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [optimizing, setOptimizing] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await post('/api/career/master/append', { baseRevision: revision, section, group, kind, text });
      setText('');
      setGroup('');
      setOptimizing(false);
      await onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
      <h2 className="mb-3 text-sm font-semibold text-zinc-800 dark:text-zinc-200">新增工作经历 / 段落</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <Label>章节</Label>
          <Input list="career-sections" value={section} onChange={(event) => setSection(event.target.value)} />
          <datalist id="career-sections">
            {SECTIONS.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div>
          <Label>所属经历</Label>
          <Input list="career-groups" value={group} onChange={(event) => setGroup(event.target.value)} placeholder="如：产品经理｜某某公司　2026.01—至今" />
          <datalist id="career-groups">
            {groups.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div>
          <Label>类型</Label>
          <div className="flex h-9 items-center gap-3 text-sm">
            <label className="flex items-center gap-1">
              <input type="radio" checked={kind === 'bullet'} onChange={() => setKind('bullet')} /> 要点
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={kind === 'header'} onChange={() => setKind('header')} /> 经历标题
            </label>
          </div>
        </div>
      </div>
      <Textarea className="mt-3" rows={3} value={text} onChange={(event) => setText(event.target.value)} placeholder="写下真实做过的事、指标或结果，可先点下方「AI 去味优化」调整风格后再存入。" />
      {optimizing && kind === 'bullet' && (
        <ExperienceOptimizer
          text={text}
          section={section}
          group={group}
          onApply={(optimized) => {
            setText(optimized);
            setOptimizing(false);
          }}
          onClose={() => setOptimizing(false)}
        />
      )}
      {error && (
        <div className="mt-2">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={disabled || busy || !text.trim()} onClick={() => void submit()}>
          加入母简历
        </Button>
        {kind === 'bullet' && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || busy || !text.trim()}
            onClick={() => setOptimizing((v) => !v)}
          >
            AI 去味优化
          </Button>
        )}
      </div>
    </section>
  );
}
