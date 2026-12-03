'use client';

import { useEffect, useRef, useState } from 'react';
import { Sparkles, RefreshCw, Check, X, Plus, Layers, ShieldAlert, MessageSquareText, SlidersHorizontal, Download, Upload, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { hasModel, modelHeaders, post, request } from '@/lib/career/client';
import { BUILTIN_DIRECTION_PRESETS, type TargetDirectionView } from '@/lib/career/materials-types';
import type { PromptPackView } from '@/lib/career/optimizer/types';
import type { Fact, ProposalRiskFlag } from '@/lib/career/types';
import { ContextPickerDrawer, type ContextPickerFactOption } from './context-picker-drawer';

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

function saveCustomStyles(items: CustomStyleStored[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOM_STYLES_KEY, JSON.stringify(items.slice(0, 20)));
  } catch {
    // ignore storage quota errors
  }
}

function useOptimizeStyles() {
  const [customStyles, setCustomStyles] = useState<CustomStyleStored[]>([]);

  useEffect(() => {
    setCustomStyles(loadCustomStyles());
  }, []);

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
  extraInstruction: string;
  directions: DirectionChoice[];
  directionId: string;
  deepReview: boolean;
  loading: boolean;
  disabled: boolean;
  hasResult: boolean;
  onSelect: (option: StyleOption) => void;
  onSelectWithoutRun: (optionId: string) => void;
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
  const [editLabel, setEditLabel] = useState('');
  const [editInst, setEditInst] = useState('');
  const [ruleNotice, setRuleNotice] = useState('');
  const importRef = useRef<HTMLInputElement>(null);

  const selectedDir = props.directions.find((d) => d.id === props.directionId);

  useEffect(() => {
    setEditLabel(props.selectedOption.label);
    setEditInst(props.selectedOption.promptText);
  }, [props.selectedOption.id, props.selectedOption.label, props.selectedOption.promptText]);

  return (
    <div className="mt-2 space-y-2">
      {/* Archetype / Target Direction & Deep Review */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-200/70 bg-white/80 px-2.5 py-1.5 dark:border-sky-900 dark:bg-zinc-950/60">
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

        {selectedDir?.pitchHint && (
          <span className="w-full text-[10px] text-sky-700 dark:text-sky-300">
            方向侧重：{selectedDir.pitchHint}
          </span>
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
                onClick={() => props.onSelect(item)}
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

        <button
          type="button"
          disabled={props.loading || props.disabled}
          onClick={() => setManageOpen((v) => !v)}
          className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
          title="查看内置规则 Prompt、复制微调、或导入/导出自定义风格 JSON"
        >
          <SlidersHorizontal className="h-3 w-3" />
          {manageOpen ? '收起规则' : '查看/管理规则'}
        </button>

        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={props.loading || props.disabled}
          onClick={props.onRunSelected}
        >
          <RefreshCw className={`mr-1 h-3 w-3 ${props.loading ? 'animate-spin' : ''}`} />
          {props.loading ? '生成中…' : props.hasResult ? '按当前设置重生成' : '开始优化'}
        </Button>
      </div>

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
                props.onSelectWithoutRun(id);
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
                    props.onSelectWithoutRun(id);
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
    </div>
  );
}

interface OptimizeResponse {
  original: string;
  suggested: string;
  style: OptimizeStyle;
  reason: string;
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

function useMasterContextFactOptions(excludeText: string): ContextPickerFactOption[] {
  const [facts, setFacts] = useState<ContextPickerFactOption[]>([]);
  useEffect(() => {
    let active = true;
    request<{ facts?: Fact[] }>('/api/career/master')
      .then((res) => {
        if (!active || !Array.isArray(res.facts)) return;
        const list = res.facts
          .filter((f) => f.kind === 'bullet' && (f.confirmed || f.provisional) && !f.archived && f.text.trim() !== excludeText.trim())
          .map((f) => ({ id: f.id, section: f.section, group: f.group, text: f.text }));
        setFacts(list);
      })
      .catch(() => {
        // ignore if master not initialized
      });
    return () => {
      active = false;
    };
  }, [excludeText]);
  return facts;
}

export function ExperienceOptimizer({
  text,
  section,
  group,
  siblingBullets = [],
  backgroundContext,
  onApply,
  onClose,
}: {
  text: string;
  section?: string;
  group?: string;
  siblingBullets?: string[];
  backgroundContext?: string;
  onApply: (optimizedText: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const { options, addCustomStyle, updateCustomStyle, removeCustomStyle, exportStylesJson, importStylesJson } = useOptimizeStyles();
  const directions = useTargetDirections();
  const promptPacks = usePromptPacksList();
  const availableFacts = useMasterContextFactOptions(text);
  const [selectedId, setSelectedId] = useState<string>('natural');
  const [promptPackId, setPromptPackId] = useState<string>('');
  const [directionId, setDirectionId] = useState<string>('');
  const [deepReview, setDeepReview] = useState(false);
  const [extraInstruction, setExtraInstruction] = useState('');
  const [includeContext, setIncludeContext] = useState(true);
  const [contextFactIds, setContextFactIds] = useState<string[]>([]);
  const [materialIds, setMaterialIds] = useState<string[]>([]);
  const [includeGlobalSkeleton, setIncludeGlobalSkeleton] = useState(true);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<OptimizeResponse | null>(null);

  const selectedOption = options.find((item) => item.id === selectedId) ?? options[0];

  function buildPayload(option: StyleOption, previewPromptOnly = false) {
    const combinedCustom = [option.instruction?.trim(), extraInstruction.trim()].filter(Boolean).join('；');
    const dir = directions.find((d) => d.id === directionId);
    return {
      mode: 'single',
      text,
      section,
      group,
      style: option.style,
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
    try {
      const res = await post<OptimizeResponse>(
        '/api/career/master/optimize',
        buildPayload(option, false),
        modelHeaders(),
      );
      setResult(res);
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
        extraInstruction={extraInstruction}
        directions={directions}
        directionId={directionId}
        deepReview={deepReview}
        loading={loading}
        disabled={applying}
        hasResult={Boolean(result)}
        onSelect={(option) => void run(option)}
        onSelectWithoutRun={setSelectedId}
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

      {result && (
        <div className="mt-2.5 space-y-2 rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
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
                  className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300"
                >
                  {flag.label}
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" size="xs" variant="ghost" onClick={onClose} disabled={applying}>
              取消
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={applying}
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
          </div>
        </div>
      )}
    </div>
  );
}

interface GroupOptimizeResponse {
  group: string;
  style: OptimizeStyle;
  summary: string;
  reviewerCritique?: string;
  items: Array<{
    id: string;
    original: string;
    suggested: string;
    reason: string;
    riskFlags: ProposalRiskFlag[];
    changed: boolean;
    interviewQuestion?: string;
  }>;
}

export function ExperienceGroupOptimizer({
  section,
  group,
  bullets,
  onApplyBatch,
  onClose,
}: {
  section: string;
  group: string;
  bullets: Array<{ id: string; text: string }>;
  onApplyBatch: (updates: Array<{ id: string; text: string }>) => Promise<void>;
  onClose: () => void;
}) {
  const { options, addCustomStyle, updateCustomStyle, removeCustomStyle, exportStylesJson, importStylesJson } = useOptimizeStyles();
  const directions = useTargetDirections();
  const [selectedId, setSelectedId] = useState<string>('natural');
  const [directionId, setDirectionId] = useState<string>('');
  const [deepReview, setDeepReview] = useState(false);
  const [extraInstruction, setExtraInstruction] = useState('');
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<GroupOptimizeResponse | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  const selectedOption = options.find((item) => item.id === selectedId) ?? options[0];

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
    const combinedCustom = [option.instruction?.trim(), extraInstruction.trim()].filter(Boolean).join('；');
    const dir = directions.find((d) => d.id === directionId);
    try {
      const res = await post<GroupOptimizeResponse>(
        '/api/career/master/optimize',
        {
          mode: 'group',
          section,
          group,
          bullets,
          style: option.style,
          deepReview,
          ...(dir ? { direction: { name: dir.name, focusKeywords: dir.focusKeywords, prioritySkills: dir.prioritySkills, pitchHint: dir.pitchHint } } : {}),
          ...(combinedCustom ? { customInstruction: combinedCustom } : {}),
        },
        modelHeaders(),
      );
      setResult(res);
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

  const pickedUpdates = (result?.items ?? [])
    .filter((item) => item.changed && checked[item.id])
    .map((item) => ({ id: item.id, text: item.suggested }));

  return (
    <div className="border-b border-sky-200 bg-sky-50/45 p-3 text-xs dark:border-sky-900 dark:bg-sky-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-sky-900 dark:text-sky-200">
          <Layers className="h-3.5 w-3.5" />
          <span>整段经历 AI 协同优化（通读全部 {bullets.length} 条要点，去重分工）</span>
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

      <OptimizeStyleBar
        options={options}
        selectedOption={selectedOption}
        extraInstruction={extraInstruction}
        directions={directions}
        directionId={directionId}
        deepReview={deepReview}
        loading={loading}
        disabled={applying}
        hasResult={Boolean(result)}
        onSelect={(option) => void run(option)}
        onSelectWithoutRun={setSelectedId}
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

          <div className="rounded-lg border border-sky-200/80 bg-white px-3 py-2 text-[11px] text-sky-900 dark:border-sky-900 dark:bg-zinc-950 dark:text-sky-200">
            <span className="font-medium">整段分工思路：</span>
            {result.summary}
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
                            className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300"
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
            <Button
              type="button"
              size="xs"
              disabled={applying || pickedUpdates.length === 0}
              onClick={async () => {
                setApplying(true);
                try {
                  await onApplyBatch(pickedUpdates);
                } finally {
                  setApplying(false);
                }
              }}
            >
              <Check className="mr-1 h-3 w-3" />
              {applying ? '保存中…' : `采用已勾选的 ${pickedUpdates.length} 条`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
