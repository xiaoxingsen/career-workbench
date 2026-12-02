'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Download, FileText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ALL_TEMPLATES, TEMPLATE_GROUPS } from '@/lib/career/templates';
import { downloadMasterResume } from '@/lib/career/client';
import type { Fact } from '@/lib/career/types';

export function MasterExportModal({
  open,
  facts,
  onClose,
  onDone,
}: {
  open: boolean;
  facts: Fact[];
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const visible = useMemo(() => facts.filter((f) => !f.archived), [facts]);
  const [mode, setMode] = useState<'all' | 'select'>('all');
  const [format, setFormat] = useState<'pdf' | 'docx' | 'md'>('pdf');
  const [template, setTemplate] = useState<string>('classic');
  const [pickedIds, setPickedIds] = useState<Set<string>>(() => new Set(visible.map((f) => f.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setPickedIds(new Set(visible.map((f) => f.id)));
      setError('');
      try {
        const preferred = localStorage.getItem('cw_preferred_template');
        if (preferred && ALL_TEMPLATES.some((t) => t.id === preferred)) {
          setTemplate(preferred);
        }
      } catch {
        // ignore storage errors
      }
    }
  }, [open, visible]);

  const sections = useMemo(() => {
    const map = new Map<string, Fact[]>();
    for (const f of visible) {
      const list = map.get(f.section) ?? [];
      list.push(f);
      map.set(f.section, list);
    }
    return Array.from(map.entries());
  }, [visible]);

  if (!open) return null;

  const selectableCount = pickedIds.size;

  const toggleAll = (checked: boolean) => {
    setPickedIds(checked ? new Set(visible.map((f) => f.id)) : new Set());
  };

  const toggleSection = (items: Fact[], checked: boolean) => {
    setPickedIds((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  };

  const toggleItem = (id: string, checked: boolean) => {
    setPickedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleExport = async () => {
    setBusy(true);
    setError('');
    try {
      try {
        localStorage.setItem('cw_preferred_template', template);
      } catch {
        // ignore storage errors
      }
      const { fileName, openedFolder } = await downloadMasterResume({
        format,
        template,
        ...(mode === 'select' ? { factIds: Array.from(pickedIds) } : {}),
      });
      onDone?.(openedFolder ? `已导出 ${fileName}，并已自动打开所在文件夹` : `已导出 ${fileName}`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-zinc-600 dark:text-zinc-300" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">导出母简历</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Export scope */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMode('all')}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                mode === 'all'
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300'
              }`}
            >
              一键导出整份简历（{visible.length} 条）
            </button>
            <button
              type="button"
              onClick={() => setMode('select')}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                mode === 'select'
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300'
              }`}
            >
              多选分段导出（已选 {selectableCount} 条）
            </button>
          </div>

          {/* Format + Template */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-600 dark:text-zinc-400">导出格式</label>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { id: 'pdf' as const, label: 'PDF' },
                  { id: 'docx' as const, label: 'Word' },
                  { id: 'md' as const, label: 'Markdown' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFormat(item.id)}
                    className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                      format === item.id
                        ? 'border-sky-600 bg-sky-50 text-sky-900 dark:border-sky-400 dark:bg-sky-950/40 dark:text-sky-200'
                        : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-600 dark:text-zinc-400">排版模板（PDF / Word）</label>
              <select
                value={template}
                disabled={format === 'md'}
                onChange={(e) => setTemplate(e.target.value)}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800 disabled:bg-zinc-100 disabled:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
              >
                {TEMPLATE_GROUPS.map((group) => (
                  <optgroup key={group} label={group}>
                    {ALL_TEMPLATES.filter((t) => t.group === group).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          {/* Section / Bullet Multi-Select */}
          {mode === 'select' && (
            <div className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-700 dark:text-zinc-300">勾选要导出的板块或段落</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => toggleAll(true)} className="text-sky-700 hover:underline">
                    全选
                  </button>
                  <button type="button" onClick={() => toggleAll(false)} className="text-zinc-500 hover:underline">
                    清空
                  </button>
                </div>
              </div>

              <div className="max-h-64 space-y-2.5 overflow-y-auto pr-1">
                {sections.map(([sectionName, items]) => {
                  const checkedCount = items.filter((i) => pickedIds.has(i.id)).length;
                  const allChecked = checkedCount === items.length && items.length > 0;
                  return (
                    <div key={sectionName} className="rounded-lg border border-zinc-200/80 bg-zinc-50/50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/40">
                      <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={allChecked}
                            onChange={(e) => toggleSection(items, e.target.checked)}
                          />
                          {sectionName}
                        </span>
                        <span className="font-normal text-zinc-500">
                          {checkedCount}/{items.length}
                        </span>
                      </label>
                      <div className="mt-2 space-y-1 pl-4">
                        {items.map((item) => (
                          <label
                            key={item.id}
                            className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-xs hover:bg-white dark:hover:bg-zinc-900"
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5 shrink-0"
                              checked={pickedIds.has(item.id)}
                              onChange={(e) => toggleItem(item.id, e.target.checked)}
                            />
                            <span className={`${item.kind === 'header' ? 'font-medium text-zinc-900 dark:text-zinc-100' : 'text-zinc-600 dark:text-zinc-300'}`}>
                              {item.text}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
          <div>
            {typeof window !== 'undefined' && window.jade?.openExportsDir && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void window.jade?.openExportsDir?.()}
                disabled={busy}
              >
                打开导出文件夹
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || (mode === 'select' && selectableCount === 0)}
              onClick={() => void handleExport()}
            >
              {busy ? (
                '正在生成导出文件…'
              ) : (
                <>
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  {mode === 'all' ? `一键导出 (${format.toUpperCase()})` : `导出已选 ${selectableCount} 条`}
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
