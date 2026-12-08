'use client';

import { useOptimizerInputs, useRetainMaster } from './master-retention';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Sparkles, RefreshCw, Check, X, Plus, Layers, ShieldAlert, MessageSquareText, SlidersHorizontal, Download, Upload, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { hasModel, modelHeaders, post, request } from '@/lib/career/client';
import { BUILTIN_DIRECTION_PRESETS, MATERIAL_ROLE_BADGE, type MaterialPositioning, type TargetDirectionView } from '@/lib/career/materials-types';
import { REWRITE_DEPTH_PRESETS } from '@/lib/career/optimizer/pm-rubric';
import type { PromptPackView } from '@/lib/career/optimizer/types';
import type { ProposalRiskFlag, RewriteDepth } from '@/lib/career/types';
import { ContextPickerDrawer } from './context-picker-drawer';

const DEPTH_KEYS: RewriteDepth[] = ['faithful', 'enrich', 'elevate'];

export function RewriteDepthSelector(props: {
  value: RewriteDepth;
  onChange: (depth: RewriteDepth) => void;
  disabled?: boolean;
  compact?: boolean;
  recommendedDepth?: RewriteDepth;
}) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300">润色力度：</span>
        {DEPTH_KEYS.map((key) => {
          const preset = REWRITE_DEPTH_PRESETS[key];
          const active = props.value === key;
          const isRec = props.recommendedDepth === key;
          const activeColor =
            key === 'elevate'
              ? 'border-amber-600 bg-amber-500 text-white'
              : key === 'enrich'
                ? 'border-sky-600 bg-sky-600 text-white'
                : 'border-emerald-600 bg-emerald-600 text-white';
          const idleColor =
            key === 'elevate'
              ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300'
              : key === 'enrich'
                ? 'border-sky-200 bg-sky-50/70 text-sky-800 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/30 dark:text-sky-300'
                : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300';
          return (
            <button
              key={key}
              type="button"
              disabled={props.disabled}
              title={preset.hint}
              onClick={() => props.onChange(key)}
              className={`inline-flex items-center gap-1 rounded-full border font-medium transition ${
                props.compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
              } ${active ? activeColor : idleColor}`}
            >
              <span>{preset.uiLabel}</span>
              {isRec && <span className="rounded bg-white/30 px-1 text-[9px]">推荐</span>}
            </button>
          );
        })}
      </div>
      {!props.compact && (
        <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
          {REWRITE_DEPTH_PRESETS[props.value].uiHint}
        </p>
      )}
    </div>
  );
}

export type OptimizeStyle = 'natural' | 'result' | 'star' | 'senior' | 'concise' | 'custom';

interface StyleOption {
  id: string;
  style: OptimizeStyle;
  label: string;
  hint: string;
  promptText: string;
  instruction?: string;
  isCustom?: boolean;
}

const BUILTIN_STYLES: StyleOption[] = [
  {
    id: 'natural',
    style: 'natural',
    label: '大白话干练',
    hint: '去官话和 AI 味',
    promptText: '用有工作经验的人自己写简历的口吻来改：口语化但干脆利落，动作和结果直接说清楚，绝不端着，绝不用 AI 八股文。',
  },
  {
    id: 'result',
    style: 'result',
    label: '结果优先',
    hint: '先说结果/产出',
    promptText: '把这句话改成结果优先结构：开头直接点出交付物、业务改善或量化变化（只准用原句已有数字，禁止编造新数字），后面紧跟关键动作。',
  },
  {
    id: 'star',
    style: 'star',
    label: 'STAR 复盘',
    hint: '场景-动作-结果',
    promptText: '按「当时的实际问题/目标 → 自己动手做了什么 → 最后带来什么结果」的自然叙事顺序重组，读起来顺畅真实，不生搬硬套标签词。',
  },
  {
    id: 'senior',
    style: 'senior',
    label: '资深视角',
    hint: '突出取舍与推进',
    promptText: '把重点放到“为什么这么做、做了什么取舍或协同”，体现判断力和负责感；严禁把参与/配合拔高成主导/独立。',
  },
  {
    id: 'concise',
    style: 'concise',
    label: '精简一句',
    hint: '删虚词直给事实',
    promptText: '大刀阔斧删掉修饰语、铺垫和虚词，尽量压缩成一句话直给核心动作、范围和事实结果。',
  },
];

const CUSTOM_STYLES_KEY = 'career_custom_optimize_styles_v1';

interface CustomStyleStored {
  id: string;
  label: string;
  instruction: string;
}

function loadCustomStyles(): CustomStyleStored[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_STYLES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CustomStyleStored => Boolean(item && typeof item.id === 'string' && typeof item.label === 'string' && typeof item.instruction === 'string'))
      .slice(0, 20);
  } catch {
    return [];
  }
}

const EMPTY_CUSTOM_STYLES: CustomStyleStored[] = [];
let customStylesCacheRaw: string | null = null;
let customStylesCacheParsed: CustomStyleStored[] = EMPTY_CUSTOM_STYLES;
let customStyleListeners: Array<() => void> = [];

function emitCustomStylesChange() {
  for (const listener of customStyleListeners) listener();
}

function subscribeCustomStyles(listener: () => void) {
  customStyleListeners.push(listener);
  return () => {
    customStyleListeners = customStyleListeners.filter((l) => l !== listener);
  };
}

function getCustomStylesSnapshot(): CustomStyleStored[] {
  if (typeof window === 'undefined') return EMPTY_CUSTOM_STYLES;
  try {
    const raw = window.localStorage.getItem(CUSTOM_STYLES_KEY);
    if (raw === customStylesCacheRaw) return customStylesCacheParsed;
    customStylesCacheRaw = raw;
    customStylesCacheParsed = loadCustomStyles();
    return customStylesCacheParsed;
  } catch {
    return EMPTY_CUSTOM_STYLES;
  }
}

function saveCustomStyles(items: CustomStyleStored[]) {
  if (typeof window === 'undefined') return;
  try {
    const next = items.slice(0, 20);
    const json = JSON.stringify(next);
    window.localStorage.setItem(CUSTOM_STYLES_KEY, json);
    customStylesCacheRaw = json;
    customStylesCacheParsed = next;
    emitCustomStylesChange();
  } catch {
    // ignore storage quota errors
  }
}

function useOptimizeStyles() {
  const customStyles = useSyncExternalStore(
    subscribeCustomStyles,
    getCustomStylesSnapshot,
    () => EMPTY_CUSTOM_STYLES,
  );
  const setCustomStyles = useCallback(
    (updater: CustomStyleStored[] | ((prev: CustomStyleStored[]) => CustomStyleStored[])) => {
      const current = getCustomStylesSnapshot();
      const next = typeof updater === 'function' ? updater(current) : updater;
      saveCustomStyles(next);
    },
    [],
  );

  const options: StyleOption[] = [
    ...BUILTIN_STYLES,
    ...customStyles.map((item) => ({
      id: item.id,
      style: 'custom' as const,
      label: item.label,
      hint: item.instruction,
      promptText: item.instruction,
      instruction: item.instruction,
      isCustom: true,
    })),
  ];

  const addCustomStyle = (label: string, instruction: string) => {
    const cleanLabel = label.trim().slice(0, 18);
    const cleanInst = instruction.trim().slice(0, 300);
    if (!cleanLabel || !cleanInst) return null;
    const item: CustomStyleStored = { id: `custom:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`, label: cleanLabel, instruction: cleanInst };
    const next = [...customStyles, item];
    setCustomStyles(next);
    saveCustomStyles(next);
    return item.id;
  };

  const updateCustomStyle = (id: string, label: string, instruction: string) => {
    const cleanLabel = label.trim().slice(0, 18);
    const cleanInst = instruction.trim().slice(0, 300);
    if (!cleanLabel || !cleanInst) return;
    const next = customStyles.map((item) => (item.id === id ? { ...item, label: cleanLabel, instruction: cleanInst } : item));
    setCustomStyles(next);
    saveCustomStyles(next);
  };

  const removeCustomStyle = (id: string) => {
    const next = customStyles.filter((item) => item.id !== id);
    setCustomStyles(next);
    saveCustomStyles(next);
  };

  const exportStylesJson = () => {
    const payload = {
      format: 'career-workbench/optimize-styles',
      version: 1,
      styles: customStyles.map(({ label, instruction }) => ({ label, instruction })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'career-optimize-styles.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const importStylesJson = (rawText: string): { added: number; error?: string } => {
    try {
      const parsed = JSON.parse(rawText) as { styles?: unknown } | Array<{ label?: unknown; instruction?: unknown }>;
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.styles) ? parsed.styles : null;
      if (!list) return { added: 0, error: 'JSON 格式需为包含 styles 数组或规则数组' };
      const existingKeys = new Set(customStyles.map((s) => `${s.label}::${s.instruction}`));
      const toAdd: CustomStyleStored[] = [];
      for (const entry of list) {
        const label = typeof entry?.label === 'string' ? entry.label.trim().slice(0, 18) : '';
        const instruction = typeof entry?.instruction === 'string' ? entry.instruction.trim().slice(0, 300) : '';
        if (!label || !instruction || existingKeys.has(`${label}::${instruction}`)) continue;
        existingKeys.add(`${label}::${instruction}`);
        toAdd.push({
          id: `custom:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
          label,
          instruction,
        });
      }
      if (toAdd.length > 0) {
        const next = [...customStyles, ...toAdd];
        setCustomStyles(next);
        saveCustomStyles(next);
      }
      return { added: toAdd.length };
    } catch {
      return { added: 0, error: '无法解析 JSON 文件' };
    }
  };

  return { options, customStyles, addCustomStyle, updateCustomStyle, removeCustomStyle, exportStylesJson, importStylesJson };
}

interface DirectionChoice {
  id: string;
  key?: string;
  name: string;
  focusKeywords: string[];
  prioritySkills: string[];
  pitchHint: string;
}

let cachedDirections: DirectionChoice[] | null = null;

function fallbackDirections(): DirectionChoice[] {
  return BUILTIN_DIRECTION_PRESETS.map((p) => ({
    id: p.key,
    key: p.key,
    name: p.name,
    focusKeywords: p.focusKeywords,
    prioritySkills: p.prioritySkills,
    pitchHint: p.pitchHint,
  }));
}

function useTargetDirections() {
  const [directions, setDirections] = useState<DirectionChoice[]>(() => cachedDirections ?? fallbackDirections());

  useEffect(() => {
    if (cachedDirections) return;
    let active = true;
    request<TargetDirectionView[]>('/api/career/directions')
      .then((rows) => {
        if (!active || !Array.isArray(rows) || rows.length === 0) return;
        const mapped = rows
          .filter((r) => r.enabled)
          .map((r) => ({
            id: r.id,
            key: r.key,
            name: r.name,
            focusKeywords: r.focusKeywords ?? [],
            prioritySkills: r.prioritySkills ?? [],
            pitchHint: r.pitchHint ?? '',
          }));
        if (mapped.length > 0) {
          cachedDirections = mapped;
          setDirections(mapped);
        }
      })
      .catch(() => {
        // fallback already loaded
      });
    return () => {
      active = false;
    };
  }, []);

  return directions;
}

function OptimizeStyleBar(props: {
  options: StyleOption[];
  selectedOption: StyleOption;
  rewriteDepth: RewriteDepth;
  onChangeRewriteDepth: (depth: RewriteDepth) => void;
  isMasterContext?: boolean;
  extraInstruction: string;
  directions: DirectionChoice[];
  directionId: string;
  deepReview: boolean;
  loading: boolean;
  disabled: boolean;
  hasResult: boolean;
  settingsChanged: boolean;
  onSelect: (optionId: string) => void;
  onChangeExtra: (value: string) => void;
  onChangeDirection: (id: string) => void;
  onChangeDeepReview: (checked: boolean) => void;
  onRunSelected: () => void;
  onAddCustom: (label: string, instruction: string) => string | null;
  onUpdateCustom: (id: string, label: string, instruction: string) => void;
  onRemoveCustom: (id: string) => void;
  onExportStyles: () => void;
  onImportStyles: (rawText: string) => { added: number; error?: string };
}) {
  const [adding, setAdding] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newInst, setNewInst] = useState('');
  const [draftEdits, setDraftEdits] = useState<Record<string, { label: string; inst: string }>>({});
  const [ruleNotice, setRuleNotice] = useState('');
  const importRef = useRef<HTMLInputElement>(null);

  const selectedDir = props.directions.find((d) => d.id === props.directionId);
  const editLabel = draftEdits[props.selectedOption.id]?.label ?? props.selectedOption.label;
  const editInst = draftEdits[props.selectedOption.id]?.inst ?? props.selectedOption.promptText;
  const setEditLabel = (label: string) =>
    setDraftEdits((prev) => ({
      ...prev,
      [props.selectedOption.id]: {
        label,
        inst: prev[props.selectedOption.id]?.inst ?? props.selectedOption.promptText,
      },
    }));
  const setEditInst = (inst: string) =>
    setDraftEdits((prev) => ({
      ...prev,
      [props.selectedOption.id]: {
        label: prev[props.selectedOption.id]?.label ?? props.selectedOption.label,
        inst,
      },
    }));

  return (
    <div className="mt-2 space-y-2">
      {/* Orthogonal 3-Tier Depth Selector */}
      <div className="rounded-lg border border-zinc-200/80 bg-white/90 px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-950/70">
        <RewriteDepthSelector
          value={props.rewriteDepth}
          onChange={props.onChangeRewriteDepth}
          disabled={props.loading || props.disabled}
        />
        {props.isMasterContext && props.rewriteDepth === 'elevate' && (
          <p className="mt-1 text-[10px] font-medium text-amber-700 dark:text-amber-300">
            简历底稿保护已开启：3档拔高不可直接覆盖已确认原句，生成后仅可「存为待你确认的草稿条」或「复制去定制简历使用」。
          </p>
        )}
      </div>

      {/* Style buttons */}
      <div className="flex flex-wrap items-center gap-1.5">
        {props.options.map((item) => {
          const active = props.selectedOption.id === item.id;
          return (
            <span key={item.id} className="inline-flex items-center">
              <button
                type="button"
                disabled={props.loading || props.disabled}
                onClick={() => props.onSelect(item.id)}
                title={item.hint}
                className={`border px-2.5 py-1 text-[11px] font-medium transition ${
                  item.isCustom ? 'rounded-l-full' : 'rounded-full'
                } ${
                  active
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                }`}
              >
                {item.label}
              </button>
              {item.isCustom && (
                <button
                  type="button"
                  disabled={props.loading || props.disabled}
                  onClick={() => props.onRemoveCustom(item.id)}
                  title="删除自定义风格"
                  className="rounded-r-full border border-l-0 border-zinc-200 bg-white px-1.5 py-1 text-[10px] text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900"
                >
                  ×
                </button>
              )}
            </span>
          );
        })}

        <button
          type="button"
          disabled={props.loading || props.disabled}
          onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-sky-300 bg-white px-2 py-1 text-[11px] text-sky-700 hover:bg-sky-50 dark:border-sky-800 dark:bg-zinc-900 dark:text-sky-300"
        >
          <Plus className="h-3 w-3" />
          自定义风格
        </button>

        <Button
          type="button"
          size="xs"
          variant={!props.hasResult || props.settingsChanged ? 'default' : 'outline'}
          disabled={props.loading || props.disabled}
          onClick={props.onRunSelected}
        >
          {props.hasResult ? (
            <RefreshCw className={`mr-1 h-3 w-3 ${props.loading ? 'animate-spin' : ''}`} />
          ) : (
            <Sparkles className="mr-1 h-3 w-3" />
          )}
          {props.loading
            ? '生成中…'
            : !props.hasResult
              ? '开始生成'
              : props.settingsChanged
                ? '按当前设置生成'
                : '按当前设置重生成'}
        </Button>
      </div>

      {/* Folded low-frequency expert controls */}
      <details className="rounded-lg border border-sky-200/70 bg-white/80 px-2.5 py-1.5 text-[11px] dark:border-sky-900 dark:bg-zinc-950/60">
        <summary className="cursor-pointer font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300">
          ⚙️ 高级改写偏好（目标方向视角{selectedDir ? `：${selectedDir.name}` : ''} / 双轮审稿{props.deepReview ? '：已开' : ''} / 风格规则）
        </summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300">目标方向视角：</span>
          <select
            aria-label="目标方向视角"
            disabled={props.loading || props.disabled}
            value={props.directionId}
            onChange={(e) => props.onChangeDirection(e.target.value)}
            className="h-6 rounded border border-zinc-200 bg-white px-2 text-[11px] text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <option value="">通用视角（不限定方向）</option>
            {props.directions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <label
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-amber-200/80 bg-amber-50/70 px-2 py-0.5 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
            title="开启后会先起草，再另起一轮严格招聘官审稿挑刺并修订终稿（多 1 次模型调用）"
          >
            <input
              type="checkbox"
              checked={props.deepReview}
              disabled={props.loading || props.disabled}
              onChange={(e) => props.onChangeDeepReview(e.target.checked)}
            />
            招聘官双轮审稿（2 步精修）
          </label>

          <button
            type="button"
            disabled={props.loading || props.disabled}
            onClick={() => setManageOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            title="查看内置规则 Prompt、复制微调、或导入/导出自定义风格 JSON"
          >
            <SlidersHorizontal className="h-3 w-3" />
            {manageOpen ? '收起规则明细' : '查看/管理风格规则'}
          </button>

          {selectedDir?.pitchHint && (
            <span className="w-full text-[10px] text-sky-700 dark:text-sky-300">
              方向侧重：{selectedDir.pitchHint}
            </span>
          )}
        </div>
      </details>

      {/* Add Custom Style */}
      {adding && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-sky-200 bg-white p-2 dark:border-sky-900 dark:bg-zinc-950">
          <Input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="风格名（如：AI产品规则流）"
            className="h-7 w-40 text-xs"
          />
          <Input
            value={newInst}
            onChange={(e) => setNewInst(e.target.value)}
            placeholder="写清楚要求（如：保留小标题，突出规则设计与验收指标）"
            className="h-7 min-w-[220px] flex-1 text-xs"
          />
          <Button
            type="button"
            size="xs"
            disabled={!newLabel.trim() || !newInst.trim()}
            onClick={() => {
              const id = props.onAddCustom(newLabel, newInst);
              if (id) {
                props.onSelect(id);
                setNewLabel('');
                setNewInst('');
                setAdding(false);
              }
            }}
          >
            保存风格
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setAdding(false)}>
            取消
          </Button>
        </div>
      )}

      {/* Inspect / Fork / Edit / Export / Import Rules */}
      {manageOpen && (
        <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-zinc-800 dark:text-zinc-200">
              当前风格规则：「{props.selectedOption.label}」{props.selectedOption.isCustom ? '（自定义可编辑）' : '（内置预设）'}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="button" size="xs" variant="outline" onClick={props.onExportStyles}>
                <Download className="mr-1 h-3 w-3" />
                导出自定义 JSON
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => importRef.current?.click()}>
                <Upload className="mr-1 h-3 w-3" />
                导入 JSON
              </Button>
              <input
                ref={importRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const res = props.onImportStyles(await file.text());
                  setRuleNotice(res.error ? res.error : `已导入 ${res.added} 条新规则`);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {props.selectedOption.isCustom ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Input value={editLabel} onChange={(e) => setEditLabel(e.target.value)} className="h-7 w-44 text-xs" placeholder="风格名称" />
                <Button
                  type="button"
                  size="xs"
                  disabled={!editLabel.trim() || !editInst.trim()}
                  onClick={() => {
                    props.onUpdateCustom(props.selectedOption.id, editLabel, editInst);
                    setRuleNotice('已更新自定义规则');
                  }}
                >
                  保存修改
                </Button>
              </div>
              <Textarea rows={2} value={editInst} onChange={(e) => setEditInst(e.target.value)} className="text-xs" />
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="rounded bg-zinc-50 px-2.5 py-1.5 leading-5 text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                {props.selectedOption.promptText}
              </p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  const id = props.onAddCustom(`${props.selectedOption.label}·改`, props.selectedOption.promptText);
                  if (id) {
                    props.onSelect(id);
                    setRuleNotice('已复制为自定义风格，可直接修改上方规则正文');
                  }
                }}
              >
                <Copy className="mr-1 h-3 w-3" />
                复制为自定义并改写
              </Button>
            </div>
          )}
          {ruleNotice && <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{ruleNotice}</p>}
        </div>
      )}

      <div className="flex items-center gap-2">
        <Input
          value={props.extraInstruction}
          onChange={(e) => props.onChangeExtra(e.target.value)}
          placeholder="补充要求（可选，如：保留「小标题：」格式、每条控制在 75 字内、重点突出需求与规则边界）"
          className="h-7 bg-white text-xs dark:bg-zinc-950"
        />
      </div>

      {!props.loading && (
        <p
          className={`text-[11px] ${
            props.hasResult && props.settingsChanged
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-zinc-500 dark:text-zinc-400'
          }`}
        >
          {props.hasResult && props.settingsChanged
            ? '配置已调整，点击「按当前设置生成」后才会调用 AI（切换风格不会自动消耗额度）。'
            : !props.hasResult
              ? '切换风格与目标方向不会自动调用 AI，确认规则和补充要求后请点击「开始生成」。'
              : '当前结果已按所选风格生成；如需调整风格或要求，改完后点击「按当前设置生成」。'}
        </p>
      )}
    </div>
  );
}

interface OptimizeResponse {
  original: string;
  suggested: string;
  style: OptimizeStyle;
  rewriteDepth?: RewriteDepth;
  reason: string;
  elaboratedPoints?: string[];
  defenseTip?: string;
  usedMaterials?: Array<{ id: string; title: string; positioning: string }>;
  riskFlags: ProposalRiskFlag[];
  reviewerCritique?: string;
  interviewQuestion?: string;
  draftBeforeReview?: string;
  retriedForRisk?: boolean;
  promptPackName?: string;
}

function usePromptPacksList() {
  const [packs, setPacks] = useState<PromptPackView[]>([]);
  useEffect(() => {
    let active = true;
    request<{ items: PromptPackView[] }>('/api/career/prompts')
      .then((res) => {
        if (active && Array.isArray(res.items)) setPacks(res.items);
      })
      .catch(() => {
        // fallback cleanly
      });
    return () => {
      active = false;
    };
  }, []);
  return packs;
}

export function ExperienceOptimizer({
  text,
  factId,
  section,
  group,
  siblingBullets = [],
  backgroundContext,
  defaultMaterialIds,
  isMasterContext = false,
  onSaveProvisional,
  onApply,
  onClose,
}: {
  text: string;
  factId?: string;
  section?: string;
  group?: string;
  siblingBullets?: string[];
  backgroundContext?: string;
  defaultMaterialIds?: string[];
  isMasterContext?: boolean;
  onSaveProvisional?: (optimizedText: string, meta?: { defenseTip?: string }) => void | Promise<void>;
  onApply: (optimizedText: string) => void | Promise<void>;
  onClose: () => void;
}) {
  useRetainMaster();
  const { options, addCustomStyle, updateCustomStyle, removeCustomStyle, exportStylesJson, importStylesJson } = useOptimizeStyles();
  const directions = useTargetDirections();
  const promptPacks = usePromptPacksList();
  const inputs = useOptimizerInputs(defaultMaterialIds, text);
  const [selectedId, setSelectedId] = useState<string>('natural');
  const [rewriteDepth, setRewriteDepth] = useState<RewriteDepth>('faithful');
  const [promptPackId, setPromptPackId] = useState<string>('');
  const [directionId, setDirectionId] = useState<string>('');
  const [deepReview, setDeepReview] = useState(false);
  const [extraInstruction, setExtraInstruction] = useState('');
  const [includeContext, setIncludeContext] = useState(true);
  const [contextFactIds, setContextFactIds] = useState<string[]>([]);
  const { availableFacts, materialIds, setMaterialIds } = inputs;
  const [includeGlobalSkeleton, setIncludeGlobalSkeleton] = useState(true);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<OptimizeResponse | null>(null);
  const [lastRunSignature, setLastRunSignature] = useState<string>('');
  const [runSources, setRunSources] = useState('');
  const sourceChanged = Boolean(result && runSources !== inputs.signature(result.usedMaterials));

  const selectedOption = options.find((item) => item.id === selectedId) ?? options[0];
  const currentSignature = JSON.stringify({
    selectedId: selectedOption.id,
    rewriteDepth,
    directionId,
    deepReview,
    extraInstruction: extraInstruction.trim(),
    promptPackId,
    includeContext,
    contextFactIds,
    materialIds,
    includeGlobalSkeleton,
  });
  const settingsChanged = Boolean(result && lastRunSignature && lastRunSignature !== currentSignature);

  function buildPayload(option: StyleOption, previewPromptOnly = false) {
    const combinedCustom = [option.instruction?.trim(), extraInstruction.trim()].filter(Boolean).join('；');
    const dir = directions.find((d) => d.id === directionId);
    return {
      mode: 'single',
      ...(factId ? { factId } : {}),
      text,
      section,
      group,
      style: option.style,
      rewriteDepth,
      deepReview,
      ...(promptPackId ? { promptPackId } : {}),
      ...(dir ? { direction: { key: dir.key, name: dir.name, focusKeywords: dir.focusKeywords, prioritySkills: dir.prioritySkills, pitchHint: dir.pitchHint } } : {}),
      ...(combinedCustom ? { customInstruction: combinedCustom } : {}),
      ...(includeContext && siblingBullets.length > 0 ? { siblingBullets } : {}),
      ...(backgroundContext ? { backgroundContext } : {}),
      contextFactIds,
      materialIds,
      includeGlobalSkeleton,
      previewPromptOnly,
    };
  }

  async function run(option: StyleOption = selectedOption) {
    if (!text.trim()) {
      setError('请先填写这段经历的内容');
      return;
    }
    if (!hasModel()) {
      setError('请先在右上角「设置」中配置模型密钥（支持内置预设或自定义添加任意供应商）');
      return;
    }
    setSelectedId(option.id);
    setLoading(true);
    setError('');
    const runSignature = JSON.stringify({
      selectedId: option.id,
      rewriteDepth,
      directionId,
      deepReview,
      extraInstruction: extraInstruction.trim(),
      promptPackId,
      includeContext,
      contextFactIds,
      materialIds,
      includeGlobalSkeleton,
    });
    try {
      const res = await post<OptimizeResponse>(
        '/api/career/master/optimize',
        buildPayload(option, false),
        modelHeaders(),
      );
      setResult(res);
      setRunSources(inputs.signature(res.usedMaterials));
      setLastRunSignature(runSignature);
    } catch (err) {
      setError(err instanceof Error ? err.message : '优化失败，请检查模型设置');
    } finally {
      setLoading(false);
    }
  }

  async function previewPrompt() {
    if (!text.trim()) return null;
    try {
      return await post<{ previewPrompt?: string; estimatedChars?: number; promptPackName?: string }>(
        '/api/career/master/optimize',
        buildPayload(selectedOption, true),
        modelHeaders(),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Prompt 预览生成失败');
      return null;
    }
  }

  return (
    <div className="mt-2 rounded-xl border border-sky-200/80 bg-sky-50/40 p-3 text-xs dark:border-sky-900 dark:bg-sky-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-medium text-sky-900 dark:text-sky-200">
          <Sparkles className="h-3.5 w-3.5" />
          <span>单条 AI 优化</span>
          {promptPacks.length > 0 && (
            <select
              value={promptPackId}
              onChange={(e) => setPromptPackId(e.target.value)}
              disabled={loading || applying}
              className="h-6 rounded border border-sky-200 bg-white px-1.5 text-[11px] font-normal text-zinc-700 dark:border-sky-800 dark:bg-zinc-900 dark:text-zinc-200"
              title="选择提示词方案（可在右上角设置 → AI 提示词库自定义）"
            >
              <option value="">提示词方案：跟随默认</option>
              {promptPacks.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.isDefault ? '（默认）' : ''}
                </option>
              ))}
            </select>
          )}
          {siblingBullets.length > 0 && (
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-normal text-sky-800 dark:bg-zinc-900 dark:text-sky-300">
              <input
                type="checkbox"
                checked={includeContext}
                onChange={(e) => setIncludeContext(e.target.checked)}
              />
              携带同经历其余 {siblingBullets.length} 条要点作上下文
            </label>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-700 dark:hover:bg-zinc-800"
          title="关闭"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-2">
        <ContextPickerDrawer
          compact
          availableFacts={availableFacts}
          availableMaterials={inputs.materials}
          onMaterialUpdated={inputs.refresh}
          selectedFactIds={contextFactIds}
          onChangeFactIds={setContextFactIds}
          selectedMaterialIds={materialIds}
          onChangeMaterialIds={setMaterialIds}
          includeGlobalSkeleton={includeGlobalSkeleton}
          onChangeIncludeGlobalSkeleton={setIncludeGlobalSkeleton}
          onPreviewPrompt={previewPrompt}
        />
      </div>

      <OptimizeStyleBar
        options={options}
        selectedOption={selectedOption}
        rewriteDepth={rewriteDepth}
        onChangeRewriteDepth={setRewriteDepth}
        isMasterContext={isMasterContext}
        extraInstruction={extraInstruction}
        directions={directions}
        directionId={directionId}
        deepReview={deepReview}
        loading={loading}
        disabled={applying || !inputs.ready}
        hasResult={Boolean(result)}
        settingsChanged={settingsChanged || sourceChanged}
        onSelect={setSelectedId}
        onChangeExtra={setExtraInstruction}
        onChangeDirection={setDirectionId}
        onChangeDeepReview={setDeepReview}
        onRunSelected={() => void run(selectedOption)}
        onAddCustom={addCustomStyle}
        onUpdateCustom={updateCustomStyle}
        onRemoveCustom={removeCustomStyle}
        onExportStyles={exportStylesJson}
        onImportStyles={importStylesJson}
      />

      {error && (
        <div className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {sourceChanged && <p role="status" className="mt-2 text-xs text-amber-700">母简历或引用素材已更新，请按当前设置重新生成后再采用。</p>}
      {result && (
        <div className="mt-2.5 space-y-2 rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span
              className={`rounded px-1.5 py-0.5 font-medium ${
                (result.rewriteDepth ?? rewriteDepth) === 'elevate'
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  : (result.rewriteDepth ?? rewriteDepth) === 'enrich'
                    ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                    : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
              }`}
            >
              {REWRITE_DEPTH_PRESETS[result.rewriteDepth ?? rewriteDepth].label}
            </span>
            {result.usedMaterials?.map((m) => (
              <span
                key={m.id}
                className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                {(MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned).shortLabel} {m.title}
              </span>
            ))}
          </div>

          {result.reviewerCritique && (
            <div className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <span className="font-semibold">招聘官审稿挑刺：</span>
                {result.reviewerCritique}
              </div>
            </div>
          )}

          <div className="text-[11px] text-zinc-500">{result.reason}</div>
          <p className="leading-5 text-zinc-900 dark:text-zinc-100">{result.suggested}</p>

          {result.elaboratedPoints && result.elaboratedPoints.length > 0 && (
            <div className="rounded-md bg-sky-50/60 px-2.5 py-1.5 text-[11px] text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
              <span className="font-semibold">本次补全 / 嫁接要点：</span>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                {result.elaboratedPoints.map((pt, i) => (
                  <li key={i}>{pt}</li>
                ))}
              </ul>
            </div>
          )}

          {result.defenseTip && (
            <div className="rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <span className="font-semibold">圆场底牌（防穿帮口径）：</span>
              {result.defenseTip}
            </div>
          )}

          {result.draftBeforeReview && result.draftBeforeReview !== result.suggested && (
            <details className="text-[11px] text-zinc-400">
              <summary className="cursor-pointer hover:text-zinc-600">查看审稿前初稿</summary>
              <p className="mt-1 rounded bg-zinc-50 px-2 py-1 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">{result.draftBeforeReview}</p>
            </details>
          )}

          {result.interviewQuestion && (
            <div className="flex items-start gap-1.5 rounded-md bg-sky-50/70 px-2.5 py-1.5 text-[11px] text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
              <MessageSquareText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <span className="font-semibold">面试防穿帮追问：</span>
                {result.interviewQuestion}
              </div>
            </div>
          )}

          {result.riskFlags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {result.riskFlags.map((flag) => (
                <span
                  key={flag.code}
                  title={flag.detail}
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                    flag.code === 'placeholder_unfilled'
                      ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300'
                      : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300'
                  }`}
                >
                  {flag.label}
                </span>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button type="button" size="xs" variant="ghost" onClick={onClose} disabled={applying}>
              取消
            </Button>
            {isMasterContext && (result.rewriteDepth ?? rewriteDepth) === 'elevate' ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={applying}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(result.suggested);
                      setCopiedNotice(true);
                      setTimeout(() => setCopiedNotice(false), 2000);
                    } catch {
                      // fallback ignored
                    }
                  }}
                >
                  <Copy className="mr-1 h-3 w-3" />
                  {copiedNotice ? '已复制文案' : '仅复制文案（去岗位草稿用）'}
                </Button>
                {onSaveProvisional && (
                  <Button
                    type="button"
                    size="xs"
                    disabled={applying || !inputs.ready || sourceChanged}
                    onClick={async () => {
                      setApplying(true);
                      try {
                        await onSaveProvisional(result.suggested, { defenseTip: result.defenseTip });
                      } finally {
                        setApplying(false);
                      }
                    }}
                  >
                    <Check className="mr-1 h-3 w-3" />
                    {applying ? '保存中…' : '存为待你确认的草稿条'}
                  </Button>
                )}
              </>
            ) : (
              <Button
                type="button"
                size="xs"
                disabled={applying || !inputs.ready || sourceChanged}
                onClick={async () => {
                  setApplying(true);
                  try {
                    await onApply(result.suggested);
                  } finally {
                    setApplying(false);
                  }
                }}
              >
                <Check className="mr-1 h-3 w-3" />
                {applying ? '保存中…' : '采用这句话'}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface GroupOptimizeResponse {
  group: string;
  style: OptimizeStyle;
  rewriteDepth?: RewriteDepth;
  summary: string;
  reviewerCritique?: string;
  usedMaterials?: Array<{ id: string; title: string; positioning: string }>;
  items: Array<{
    id: string;
    original: string;
    suggested: string;
    reason: string;
    riskFlags: ProposalRiskFlag[];
    changed: boolean;
    interviewQuestion?: string;
    elaboratedPoints?: string[];
    defenseTip?: string;
  }>;
}

export function ExperienceGroupOptimizer({
  section,
  group,
  bullets,
  defaultMaterialIds,
  isMasterContext = false,
  onSaveProvisionalBatch,
  onApplyBatch,
  onClose,
}: {
  section: string;
  group: string;
  bullets: Array<{ id: string; text: string }>;
  defaultMaterialIds?: string[];
  isMasterContext?: boolean;
  onSaveProvisionalBatch?: (updates: Array<{ id: string; text: string; defenseTip?: string }>) => Promise<void>;
  onApplyBatch: (updates: Array<{ id: string; text: string }>) => Promise<void>;
  onClose: () => void;
}) {
  useRetainMaster();
  const { options, addCustomStyle, updateCustomStyle, removeCustomStyle, exportStylesJson, importStylesJson } = useOptimizeStyles();
  const directions = useTargetDirections();
  const promptPacks = usePromptPacksList();
  const inputs = useOptimizerInputs(defaultMaterialIds);
  const [selectedId, setSelectedId] = useState<string>('natural');
  const [rewriteDepth, setRewriteDepth] = useState<RewriteDepth>('faithful');
  const [promptPackId, setPromptPackId] = useState<string>('');
  const [directionId, setDirectionId] = useState<string>('');
  const [deepReview, setDeepReview] = useState(false);
  const [extraInstruction, setExtraInstruction] = useState('');
  const [contextFactIds, setContextFactIds] = useState<string[]>([]);
  const { availableFacts, materialIds, setMaterialIds } = inputs;
  const [includeGlobalSkeleton, setIncludeGlobalSkeleton] = useState(true);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<GroupOptimizeResponse | null>(null);
  const [lastRunSignature, setLastRunSignature] = useState<string>('');
  const [runSources, setRunSources] = useState('');
  const sourceChanged = Boolean(result && runSources !== inputs.signature(result.usedMaterials));
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  const selectedOption = options.find((item) => item.id === selectedId) ?? options[0];
  const currentSignature = JSON.stringify({
    selectedId: selectedOption.id,
    rewriteDepth,
    promptPackId,
    directionId,
    deepReview,
    extraInstruction: extraInstruction.trim(),
    materialIds,
  });
  const settingsChanged = Boolean(result && lastRunSignature && lastRunSignature !== currentSignature);

  function buildGroupPayload(option: StyleOption, previewPromptOnly = false) {
    const combinedCustom = [option.instruction?.trim(), extraInstruction.trim()].filter(Boolean).join('；');
    const dir = directions.find((d) => d.id === directionId);
    return {
      mode: 'group',
      section,
      group,
      bullets,
      style: option.style,
      rewriteDepth,
      deepReview,
      ...(promptPackId ? { promptPackId } : {}),
      materialIds,
      ...(dir
        ? {
            direction: {
              key: dir.key,
              name: dir.name,
              focusKeywords: dir.focusKeywords,
              prioritySkills: dir.prioritySkills,
              pitchHint: dir.pitchHint,
            },
          }
        : {}),
      ...(combinedCustom ? { customInstruction: combinedCustom } : {}),
      previewPromptOnly,
    };
  }

  async function run(option: StyleOption = selectedOption) {
    if (bullets.length === 0) {
      setError('这段经历下没有可优化的要点');
      return;
    }
    if (!hasModel()) {
      setError('请先在右上角「设置」中配置模型密钥（支持内置预设或自定义添加任意供应商）');
      return;
    }
    setSelectedId(option.id);
    setLoading(true);
    setError('');
    const runSignature = JSON.stringify({
      selectedId: option.id,
      rewriteDepth,
      promptPackId,
      directionId,
      deepReview,
      extraInstruction: extraInstruction.trim(),
      materialIds,
    });
    try {
      const res = await post<GroupOptimizeResponse>(
        '/api/career/master/optimize',
        buildGroupPayload(option, false),
        modelHeaders(),
      );
      setResult(res);
      setRunSources(inputs.signature(res.usedMaterials));
      setLastRunSignature(runSignature);
      const nextChecked: Record<string, boolean> = {};
      for (const item of res.items) {
        if (item.changed) nextChecked[item.id] = true;
      }
      setChecked(nextChecked);
    } catch (err) {
      setError(err instanceof Error ? err.message : '整段优化失败，请检查模型设置');
    } finally {
      setLoading(false);
    }
  }

  async function previewGroupPrompt() {
    if (bullets.length === 0) return null;
    try {
      return await post<{ previewPrompt?: string; estimatedChars?: number; promptPackName?: string }>(
        '/api/career/master/optimize',
        buildGroupPayload(selectedOption, true),
        modelHeaders(),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Prompt 预览生成失败');
      return null;
    }
  }

  const pickedUpdates = (result?.items ?? [])
    .filter((item) => item.changed && checked[item.id])
    .map((item) => ({ id: item.id, text: item.suggested, defenseTip: item.defenseTip }));

  return (
    <div className="border-b border-sky-200 bg-sky-50/45 p-3 text-xs dark:border-sky-900 dark:bg-sky-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-medium text-sky-900 dark:text-sky-200">
          <Layers className="h-3.5 w-3.5" />
          <span>整段经历 AI 协同优化（通读全部 {bullets.length} 条要点，去重分工）</span>
          {promptPacks.length > 0 && (
            <select
              value={promptPackId}
              onChange={(e) => setPromptPackId(e.target.value)}
              disabled={loading || applying}
              className="h-6 rounded border border-sky-200 bg-white px-1.5 text-[11px] font-normal text-zinc-700 dark:border-sky-800 dark:bg-zinc-900 dark:text-zinc-200"
            >
              <option value="">提示词方案：跟随默认</option>
              {promptPacks.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.isDefault ? '（默认）' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-700 dark:hover:bg-zinc-800"
          title="关闭"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-2">
        <ContextPickerDrawer
          compact
          availableFacts={availableFacts}
          availableMaterials={inputs.materials}
          onMaterialUpdated={inputs.refresh}
          selectedFactIds={contextFactIds}
          onChangeFactIds={setContextFactIds}
          selectedMaterialIds={materialIds}
          onChangeMaterialIds={setMaterialIds}
          includeGlobalSkeleton={includeGlobalSkeleton}
          onChangeIncludeGlobalSkeleton={setIncludeGlobalSkeleton}
          onPreviewPrompt={previewGroupPrompt}
        />
      </div>

      <OptimizeStyleBar
        options={options}
        selectedOption={selectedOption}
        rewriteDepth={rewriteDepth}
        onChangeRewriteDepth={setRewriteDepth}
        isMasterContext={isMasterContext}
        extraInstruction={extraInstruction}
        directions={directions}
        directionId={directionId}
        deepReview={deepReview}
        loading={loading}
        disabled={applying || !inputs.ready}
        hasResult={Boolean(result)}
        settingsChanged={settingsChanged || sourceChanged}
        onSelect={setSelectedId}
        onChangeExtra={setExtraInstruction}
        onChangeDirection={setDirectionId}
        onChangeDeepReview={setDeepReview}
        onRunSelected={() => void run(selectedOption)}
        onAddCustom={addCustomStyle}
        onUpdateCustom={updateCustomStyle}
        onRemoveCustom={removeCustomStyle}
        onExportStyles={exportStylesJson}
        onImportStyles={importStylesJson}
      />

      {error && (
        <div className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {sourceChanged && <p role="status" className="mt-2 text-xs text-amber-700">母简历或引用素材已更新，请按当前设置重新生成后再采用。</p>}
      {result && (
        <div className="mt-3 space-y-2.5">
          {result.reviewerCritique && (
            <div className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <span className="font-semibold">整段招聘官审稿：</span>
                {result.reviewerCritique}
              </div>
            </div>
          )}

          <div className="space-y-1.5 rounded-lg border border-sky-200/80 bg-white px-3 py-2 text-[11px] text-sky-900 dark:border-sky-900 dark:bg-zinc-950 dark:text-sky-200">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  (result.rewriteDepth ?? rewriteDepth) === 'elevate'
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                    : (result.rewriteDepth ?? rewriteDepth) === 'enrich'
                      ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                }`}
              >
                {REWRITE_DEPTH_PRESETS[result.rewriteDepth ?? rewriteDepth].label}
              </span>
              {result.usedMaterials?.map((m) => (
                <span
                  key={m.id}
                  className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  {(MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned).shortLabel} {m.title}
                </span>
              ))}
            </div>
            <div>
              <span className="font-medium">整段分工思路：</span>
              {result.summary}
            </div>
          </div>

          <div className="space-y-2">
            {result.items.map((item, idx) => (
              <div
                key={item.id}
                className="rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={!item.changed || applying}
                    checked={Boolean(item.changed && checked[item.id])}
                    onChange={(e) => setChecked((prev) => ({ ...prev, [item.id]: e.target.checked }))}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                        要点 {idx + 1}
                      </span>
                      <span>{item.reason}</span>
                      {!item.changed && <span className="text-zinc-400">· 保持原文</span>}
                    </div>
                    {item.changed ? (
                      <>
                        <p className="text-[11px] text-zinc-400 line-through">{item.original}</p>
                        <p className="leading-5 text-zinc-900 dark:text-zinc-100">{item.suggested}</p>
                      </>
                    ) : (
                      <p className="leading-5 text-zinc-600 dark:text-zinc-400">{item.original}</p>
                    )}
                    {item.elaboratedPoints && item.elaboratedPoints.length > 0 && (
                      <div className="rounded bg-sky-50/70 px-2 py-1 text-[11px] text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
                        <span className="font-medium">补全/嫁接：</span>
                        {item.elaboratedPoints.join('；')}
                      </div>
                    )}
                    {item.defenseTip && (
                      <div className="rounded border border-amber-200 bg-amber-50/70 px-2 py-1 text-[11px] text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                        <span className="font-medium">圆场底牌：</span>
                        {item.defenseTip}
                      </div>
                    )}
                    {item.interviewQuestion && (
                      <p className="text-[11px] text-sky-800 dark:text-sky-300">
                        面试追问：{item.interviewQuestion}
                      </p>
                    )}
                    {item.riskFlags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {item.riskFlags.map((flag) => (
                          <span
                            key={flag.code}
                            title={flag.detail}
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              flag.code === 'placeholder_unfilled'
                                ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300'
                                : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300'
                            }`}
                          >
                            {flag.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button type="button" size="xs" variant="ghost" onClick={onClose} disabled={applying}>
              取消
            </Button>
            {isMasterContext && (result.rewriteDepth ?? rewriteDepth) === 'elevate' ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={applying || !inputs.ready || sourceChanged || pickedUpdates.length === 0}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(pickedUpdates.map((u) => u.text).join('\n'));
                      setCopiedNotice(true);
                      setTimeout(() => setCopiedNotice(false), 2000);
                    } catch {
                      // fallback ignored
                    }
                  }}
                >
                  <Copy className="mr-1 h-3 w-3" />
                  {copiedNotice ? '已复制所选文案' : `仅复制所选 ${pickedUpdates.length} 条`}
                </Button>
                {onSaveProvisionalBatch && (
                  <Button
                    type="button"
                    size="xs"
                    disabled={applying || !inputs.ready || sourceChanged || pickedUpdates.length === 0}
                    onClick={async () => {
                      setApplying(true);
                      try {
                        await onSaveProvisionalBatch(pickedUpdates);
                      } finally {
                        setApplying(false);
                      }
                    }}
                  >
                    <Check className="mr-1 h-3 w-3" />
                    {applying ? '保存中…' : `存为 ${pickedUpdates.length} 条待你确认的草稿条`}
                  </Button>
                )}
              </>
            ) : (
              <Button
                type="button"
                size="xs"
                disabled={applying || !inputs.ready || sourceChanged || pickedUpdates.length === 0}
                onClick={async () => {
                  setApplying(true);
                  try {
                    await onApplyBatch(pickedUpdates.map(({ id, text }) => ({ id, text })));
                  } finally {
                    setApplying(false);
                  }
                }}
              >
                <Check className="mr-1 h-3 w-3" />
                {applying ? '保存中…' : `采用已勾选的 ${pickedUpdates.length} 条`}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
