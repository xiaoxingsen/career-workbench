'use client';

import { useState } from 'react';
import { Sparkles, RefreshCw, Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { hasModel, modelHeaders, post } from '@/lib/career/client';
import type { ProposalRiskFlag } from '@/lib/career/types';

export type OptimizeStyle = 'natural' | 'result' | 'star' | 'senior' | 'concise';

const STYLES: Array<{ value: OptimizeStyle; label: string; hint: string }> = [
  { value: 'natural', label: '大白话干练', hint: '去官话和 AI 味' },
  { value: 'result', label: '结果优先', hint: '先说结果/产出' },
  { value: 'star', label: 'STAR 复盘', hint: '场景-动作-结果' },
  { value: 'senior', label: '资深视角', hint: '突出取舍与推进' },
  { value: 'concise', label: '精简一句', hint: '删虚词直给事实' },
];

interface OptimizeResponse {
  original: string;
  suggested: string;
  style: OptimizeStyle;
  reason: string;
  riskFlags: ProposalRiskFlag[];
}

export function ExperienceOptimizer({
  text,
  section,
  group,
  onApply,
  onClose,
}: {
  text: string;
  section?: string;
  group?: string;
  onApply: (optimizedText: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const [style, setStyle] = useState<OptimizeStyle>('natural');
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<OptimizeResponse | null>(null);

  async function run(nextStyle: OptimizeStyle = style) {
    if (!text.trim()) {
      setError('请先填写这段经历的内容');
      return;
    }
    if (!hasModel()) {
      setError('请先在右上角「设置」中配置模型密钥（现已支持 DeepSeek）');
      return;
    }
    setStyle(nextStyle);
    setLoading(true);
    setError('');
    try {
      const res = await post<OptimizeResponse>(
        '/api/career/master/optimize',
        { text, section, group, style: nextStyle },
        modelHeaders(),
      );
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '优化失败，请检查模型设置');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-2 rounded-xl border border-sky-200/80 bg-sky-50/40 p-3 text-xs dark:border-sky-900 dark:bg-sky-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-sky-900 dark:text-sky-200">
          <Sparkles className="h-3.5 w-3.5" />
          <span>选择风格一键去 AI 味优化</span>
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

      <div className="mt-2 flex flex-wrap gap-1.5">
        {STYLES.map((item) => {
          const active = style === item.value;
          return (
            <button
              key={item.value}
              type="button"
              disabled={loading || applying}
              onClick={() => void run(item.value)}
              title={item.hint}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                active
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
              }`}
            >
              {item.label}
            </button>
          );
        })}
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={loading || applying}
          onClick={() => void run(style)}
        >
          <RefreshCw className={`mr-1 h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          {loading ? '生成中…' : result ? '换个说法' : '开始优化'}
        </Button>
      </div>

      {error && (
        <div className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {result && (
        <div className="mt-2.5 space-y-2 rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="text-[11px] text-zinc-500">{result.reason}</div>
          <p className="leading-5 text-zinc-900 dark:text-zinc-100">{result.suggested}</p>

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
