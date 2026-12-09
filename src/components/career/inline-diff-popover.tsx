'use client';

import { useState } from 'react';
import { Check, Loader2, Lock, Plus, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  computeTextDiffSegments,
  listAllInlineEditActions,
} from '@/lib/career/optimizer/inline-edit-presets';
import type {
  InlineEditActionDefinition,
  InlineEditSuggestionItem,
  QuotedResumeTarget,
} from '@/lib/career/types';
import { useSettingsStore } from '@/stores/settings-store';

interface InlineDiffPopoverProps {
  target: QuotedResumeTarget;
  loading: boolean;
  suggestions: InlineEditSuggestionItem[];
  activeActionId?: string;
  onRunAction: (action: InlineEditActionDefinition, customInstruction?: string) => void;
  onAdoptItem: (item: InlineEditSuggestionItem, lockAfterAdopt: boolean) => void;
  onAdoptAll: (items: InlineEditSuggestionItem[]) => void;
  onDismissItem: (itemId: string) => void;
  onClose: () => void;
}

export function InlineDiffPopover({
  target,
  loading,
  suggestions,
  activeActionId,
  onRunAction,
  onAdoptItem,
  onAdoptAll,
  onDismissItem,
  onClose,
}: InlineDiffPopoverProps) {
  const customActions = useSettingsStore((s) => s.customInlineEditActions);
  const addCustomAction = useSettingsStore((s) => s.addCustomInlineEditAction);
  const removeCustomAction = useSettingsStore((s) => s.removeCustomInlineEditAction);

  const allActions = listAllInlineEditActions(customActions);
  const [customPrompt, setCustomPrompt] = useState('');
  const [showNewForm, setShowNewForm] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newInstruction, setNewInstruction] = useState('');
  const [lastTriggeredAction, setLastTriggeredAction] = useState<InlineEditActionDefinition | null>(
    null,
  );

  const handleSaveCustomAction = () => {
    if (!newLabel.trim() || !newInstruction.trim()) return;
    addCustomAction({
      label: newLabel.trim(),
      icon: '✨',
      description: newInstruction.trim().slice(0, 50),
      instruction: newInstruction.trim(),
    });
    setNewLabel('');
    setNewInstruction('');
    setShowNewForm(false);
  };

  return (
    <div className="space-y-2 rounded-lg border border-brand/40 bg-card p-2.5 text-xs shadow-md">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand" />
          <span className="truncate font-semibold text-foreground">
            选中即改 · {target.groupLabel}
            {target.bulletIndex !== undefined ? ` #${target.bulletIndex + 1}` : ''}
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            单轮轻量 · 只读本段证据
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="收起微调面板"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Action Pills (Builtin + User Custom) */}
      <div className="flex flex-wrap items-center gap-1">
        {allActions.map((act) => {
          const isRunning = loading && activeActionId === act.id;
          return (
            <div key={act.id} className="inline-flex items-center">
              <button
                type="button"
                disabled={loading}
                title={act.description}
                onClick={() => {
                  setLastTriggeredAction(act);
                  onRunAction(act);
                }}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  isRunning
                    ? 'border-brand bg-brand text-brand-foreground'
                    : 'border-border bg-background text-foreground hover:border-brand/50 hover:bg-brand/5'
                }`}
              >
                {isRunning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <span>{act.icon}</span>
                )}
                <span>{act.label}</span>
              </button>
              {!act.builtin && (
                <button
                  type="button"
                  onClick={() => removeCustomAction(act.id)}
                  className="ml-0.5 rounded p-0.5 text-muted-foreground hover:text-destructive"
                  title="删除自定义微调动作"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => setShowNewForm((v) => !v)}
          className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <Plus className="h-3 w-3" />
          自定义动作
        </button>
      </div>

      {showNewForm && (
        <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2">
          <div className="flex gap-1.5">
            <input
              type="text"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="按钮名称（如：突出具身现场）"
              className="w-40 rounded border border-border bg-background px-2 py-1 text-[11px]"
            />
            <input
              type="text"
              value={newInstruction}
              onChange={(e) => setNewInstruction(e.target.value)}
              placeholder="微调提示规则（如：把产线调度动作放在句首）"
              className="flex-1 rounded border border-border bg-background px-2 py-1 text-[11px]"
            />
            <Button
              size="xs"
              disabled={!newLabel.trim() || !newInstruction.trim()}
              onClick={handleSaveCustomAction}
            >
              保存
            </Button>
          </div>
        </div>
      )}

      {/* Optional Freeform 1-line instruction */}
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={customPrompt}
          disabled={loading}
          onChange={(e) => setCustomPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && customPrompt.trim()) {
              e.preventDefault();
              const freeAct: InlineEditActionDefinition = {
                id: 'custom_inline_prompt',
                label: '自定义指令',
                icon: '✏️',
                description: customPrompt.trim(),
                instruction: customPrompt.trim(),
              };
              setLastTriggeredAction(freeAct);
              onRunAction(freeAct, customPrompt.trim());
            }
          }}
          placeholder="或输入一句具体改法（如：把日切批次口径写得更具体），按回车直改本条…"
          className="h-7 flex-1 rounded border border-border bg-background px-2 text-[11px] text-foreground outline-none focus:border-brand"
        />
        <Button
          size="xs"
          variant="outline"
          disabled={loading || !customPrompt.trim()}
          onClick={() => {
            const freeAct: InlineEditActionDefinition = {
              id: 'custom_inline_prompt',
              label: '自定义指令',
              icon: '✏️',
              description: customPrompt.trim(),
              instruction: customPrompt.trim(),
            };
            setLastTriggeredAction(freeAct);
            onRunAction(freeAct, customPrompt.trim());
          }}
          className="h-7 px-2 text-[11px]"
        >
          执行
        </Button>
      </div>

      {loading && (
        <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2 text-[11px] text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-brand" />
          正在单轮精修（仅读取本句及绑定证据，不跑全库 RAG）…
        </div>
      )}

      {/* Before / After Diff Items for Per-Item Adoption */}
      {!loading && suggestions.length > 0 && (
        <div className="space-y-2 border-t border-border/70 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-foreground">
              对照提案（共 {suggestions.length} 条，支持逐条采用）
            </span>
            {suggestions.length > 1 && (
              <Button
                size="xs"
                onClick={() => onAdoptAll(suggestions)}
                className="h-6 bg-emerald-600 px-2 text-[11px] text-white hover:bg-emerald-700"
              >
                <Check className="mr-1 h-3 w-3" />
                全部采用
              </Button>
            )}
          </div>

          <div className="space-y-2">
            {suggestions.map((sug) => {
              const segs = computeTextDiffSegments(sug.before, sug.after);
              return (
                <div
                  key={sug.id}
                  className="space-y-1.5 rounded-md border border-border bg-background p-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[10px] font-medium text-brand">{sug.diffSummary}</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {sug.evidenceUsed.slice(0, 2).map((ev) => (
                        <span
                          key={ev}
                          className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] text-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
                        >
                          依据：{ev}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Word-level Red/Green Diff View */}
                  <div className="rounded border border-border/60 bg-muted/20 p-2 text-[11px] leading-5">
                    {segs.map((seg, idx) => {
                      if (seg.type === 'del') {
                        return (
                          <del
                            key={idx}
                            className="mx-0.5 rounded bg-rose-100 px-0.5 text-rose-800 line-through dark:bg-rose-950/70 dark:text-rose-200"
                          >
                            {seg.text}
                          </del>
                        );
                      }
                      if (seg.type === 'add') {
                        return (
                          <ins
                            key={idx}
                            className="mx-0.5 rounded bg-emerald-100 px-0.5 font-medium text-emerald-900 no-underline dark:bg-emerald-950/70 dark:text-emerald-200"
                          >
                            {seg.text}
                          </ins>
                        );
                      }
                      return <span key={idx}>{seg.text}</span>;
                    })}
                  </div>

                  {sug.riskFlags.length > 0 && (
                    <div className="text-[10px] text-amber-700 dark:text-amber-300">
                      ⚠️ {sug.riskFlags.join('；')}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {lastTriggeredAction && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => onRunAction(lastTriggeredAction)}
                        className="h-6 px-2 text-[11px]"
                      >
                        <RotateCcw className="mr-1 h-3 w-3" />
                        换一版
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => onDismissItem(sug.id)}
                      className="h-6 px-2 text-[11px] text-muted-foreground"
                    >
                      <X className="mr-1 h-3 w-3" />
                      放弃
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onAdoptItem(sug, false)}
                      className="h-6 border-emerald-400 px-2 text-[11px] text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-200"
                    >
                      <Check className="mr-1 h-3 w-3" />
                      采用
                    </Button>
                    <Button
                      size="xs"
                      onClick={() => onAdoptItem(sug, true)}
                      className="h-6 bg-amber-600 px-2 text-[11px] text-white hover:bg-amber-700"
                      title="采用此修改并立即锁定，防止后续整稿重写或深度重构覆盖本条"
                    >
                      <Lock className="mr-1 h-3 w-3" />
                      采用并锁定
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
