'use client';

import type { Conflict, Fact, FactSource } from '@/lib/career/types';

/** Where a paragraph came from: file and position, the thing that lets the user check it. */
export function Sources({ sources, delivery }: { sources: FactSource[]; delivery?: Fact['delivery'] }) {
  if (delivery && delivery !== 'unknown') {
    return (
      <span className="text-xs text-zinc-500">
        交付状态：{DELIVERY[delivery]}
        {sources.length > 0 ? ` · 来源：${sources.map(sourceLabel).join('；')}` : ''}
      </span>
    );
  }
  if (sources.length === 0) return <span className="text-xs text-zinc-400">没有来源记录</span>;
  return <span className="text-xs text-zinc-500">来源：{sources.map(sourceLabel).join('；')}</span>;
}

const DELIVERY: Record<Fact['delivery'], string> = {
  live: '已上线／已交付',
  pilot: '试点运行',
  prototype: '原型／演示',
  plan: '方案／规划',
  learning: '学习／竞赛',
  unknown: '未写明',
};

const sourceLabel = (source: FactSource) => `${source.file} ${source.location}`;

export const CONFLICT_TYPE: Record<Conflict['type'], string> = {
  title: '职称写法不同',
  date: '时间不同',
  field: '联系方式不同',
  metric: '数字口径不同',
};

/** The status of a paragraph as one short word for the list. */
export function factStatus(fact: Fact): { label: string; className: string } {
  if (fact.archived) return { label: '已隐藏', className: 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400' };
  if (fact.provisional) return { label: '暂用·待核准', className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' };
  if (fact.confirmed) return { label: fact.note === '你手工添加' ? '手工添加' : '已确认', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' };
  return { label: '待核实', className: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' };
}

export const StatusBadge = ({ fact }: { fact: Fact }) => {
  const status = factStatus(fact);
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs ${status.className}`}>{status.label}</span>;
};
