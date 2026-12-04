'use client';

import { useState } from 'react';
import {
  QUADRANT_X_THRESHOLD,
  QUADRANT_Y_THRESHOLD,
  type DiscoveryQuadrant,
  type DiscoveryVisualSummary,
  type MatchLensView,
} from '@/lib/career/matching/types';

interface DiscoveryVisualBoardProps {
  lenses: MatchLensView[];
  activeLensId?: string;
  onSelectLens: (lensId: string) => void;
  summary: DiscoveryVisualSummary | null;
  selectedDirection: string;
  onSelectDirection: (directionKey: string) => void;
  selectedQuadrant: string;
  onSelectQuadrant: (quadrant: string) => void;
  selectedTier: string;
  onSelectTier: (tier: string) => void;
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  viewMode: 'list' | 'cards';
  onViewModeChange: (mode: 'list' | 'cards') => void;
  onSearchByDirection?: (directionName: string) => void;
  onClose?: () => void;
}

const QUADRANT_META: Record<
  DiscoveryQuadrant,
  { label: string; short: string; color: string; dotColor: string }
> = {
  priority_target: {
    label: '右上・优先冲刺（高适配 × 高偏好）',
    short: '优先冲刺',
    color: 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200',
    dotColor: '#059669',
  },
  high_fit_low_pref: {
    label: '右下・适配高但条件待议',
    short: '适配高/条件待议',
    color: 'border-sky-200 bg-sky-50/70 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200',
    dotColor: '#0284c7',
  },
  stretch_high_value: {
    label: '左上・高价值可冲（偏好高 × 需补能力）',
    short: '高价值可冲',
    color: 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
    dotColor: '#d97706',
  },
  low_priority: {
    label: '左下・暂低优先级',
    short: '暂低优',
    color: 'border-border bg-muted/40 text-muted-foreground',
    dotColor: '#71717a',
  },
};

export function DiscoveryVisualBoard({
  lenses,
  activeLensId,
  onSelectLens,
  summary,
  selectedDirection,
  onSelectDirection,
  selectedQuadrant,
  onSelectQuadrant,
  selectedTier,
  onSelectTier,
  selectedJobId,
  onSelectJob,
  viewMode,
  onViewModeChange,
  onSearchByDirection,
  onClose,
}: DiscoveryVisualBoardProps) {
  const [hoveredPointId, setHoveredPointId] = useState<string | null>(null);

  const activeLens = lenses.find((l) => l.id === activeLensId) ?? lenses[0];
  const activeDirectionMeta = summary?.byDirection.find(
    (d) => d.directionKey === selectedDirection,
  );
  const hoveredPoint = summary?.points.find((p) => p.jobId === hoveredPointId) ?? null;

  const hasDrillFilter =
    selectedDirection !== 'all' || selectedQuadrant !== 'all' || selectedTier !== 'all';

  const xSplit = Math.round((QUADRANT_X_THRESHOLD / 100) * 320); // 208
  const ySplit = Math.round(220 - (QUADRANT_Y_THRESHOLD / 100) * 220); // 88

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-xs">
      {/* Top Row: Board Title + Lens Weights + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg bg-brand px-2.5 py-1 text-xs font-semibold text-brand-foreground">
            多维匹配分析看板
          </span>
          {activeLens && (
            <span className="text-xs text-muted-foreground">
              当前视角权重：实证 {activeLens.weights.resume_evidence} · 方向 {activeLens.weights.direction_fit} · 潜力{' '}
              {activeLens.weights.material_potential} · 偏好 {activeLens.weights.preference_fit}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onViewModeChange('list')}
              className={`rounded-md px-2.5 py-1 ${
                viewMode === 'list' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'
              }`}
            >
              紧凑列表
            </button>
            <button
              type="button"
              onClick={() => onViewModeChange('cards')}
              className={`rounded-md px-2.5 py-1 ${
                viewMode === 'cards' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'
              }`}
            >
              4维卡片视图
            </button>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              收起看板
            </button>
          )}
        </div>
      </div>

      {/* Lens Switcher Pills */}
      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
        <span className="text-xs font-medium text-muted-foreground">评分视角：</span>
        {lenses.map((lens) => {
          const active = lens.id === activeLens?.id;
          return (
            <button
              key={lens.id}
              type="button"
              onClick={() => onSelectLens(lens.id)}
              title={lens.description}
              className={`rounded-full border px-3 py-1 text-xs transition ${
                active
                  ? 'border-brand bg-brand font-medium text-brand-foreground'
                  : 'border-border bg-background text-foreground hover:bg-accent'
              }`}
            >
              {lens.name}
            </button>
          );
        })}
      </div>

      {/* Direction Quick Filter Pills + Direct Search Bridge */}
      {summary && summary.byDirection.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">方向下钻：</span>
          <button
            type="button"
            onClick={() => onSelectDirection('all')}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${
              selectedDirection === 'all'
                ? 'border-sky-600 bg-sky-600 text-white'
                : 'border-border bg-muted/50 text-foreground hover:bg-accent'
            }`}
          >
            全部方向 ({summary.total})
          </button>
          {summary.byDirection.map((dir) => {
            const active = selectedDirection === dir.directionKey;
            return (
              <button
                key={dir.directionKey}
                type="button"
                onClick={() => onSelectDirection(active ? 'all' : dir.directionKey)}
                className={`rounded-full border px-2.5 py-0.5 text-xs ${
                  active
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : 'border-border bg-background text-foreground hover:bg-accent'
                }`}
              >
                {dir.directionName} · {dir.count} 岗
                {dir.count > 0 ? ` (均分 ${dir.avgCompositeScore})` : ''}
              </button>
            );
          })}
          {activeDirectionMeta && onSearchByDirection && (
            <button
              type="button"
              onClick={() => onSearchByDirection(activeDirectionMeta.directionName)}
              className="ml-auto rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              用「{activeDirectionMeta.directionName}」填入搜岗词 ↗
            </button>
          )}
        </div>
      )}

      {/* Active Drill Filters Banner */}
      {hasDrillFilter && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200">
          <span>当前可视化下钻筛选：</span>
          {selectedTier !== 'all' && (
            <span className="rounded bg-background px-2 py-0.5 font-medium text-foreground">层级: {selectedTier}</span>
          )}
          {selectedDirection !== 'all' && (
            <span className="rounded bg-background px-2 py-0.5 font-medium text-foreground">
              方向: {activeDirectionMeta?.directionName ?? selectedDirection}
            </span>
          )}
          {selectedQuadrant !== 'all' && (
            <span className="rounded bg-background px-2 py-0.5 font-medium text-foreground">
              象限: {QUADRANT_META[selectedQuadrant as DiscoveryQuadrant]?.short ?? selectedQuadrant}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              onSelectDirection('all');
              onSelectQuadrant('all');
              onSelectTier('all');
            }}
            className="ml-auto text-xs font-medium underline"
          >
            清除下钻筛选
          </button>
        </div>
      )}

      {/* Visual Grid */}
      {summary && summary.total > 0 && (
        <div className="grid gap-4 pt-1 lg:grid-cols-12">
          {/* Left 7 cols: Tier Cards + Funnel + Direction Bars */}
          <div className="space-y-3 lg:col-span-7">
            {/* Tier Cards */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  ['priority', '75+ 重点冲刺', summary.tiers.priority, 'border-emerald-200 bg-emerald-50/60 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'],
                  ['tailorable', '55-74 可精修投递', summary.tiers.tailorable, 'border-sky-200 bg-sky-50/60 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200'],
                  ['exploratory', '<55 探索补短板', summary.tiers.exploratory, 'border-amber-200 bg-amber-50/60 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'],
                  ['filtered', '规则拦截/已忽略', summary.tiers.filtered, 'border-border bg-muted/50 text-muted-foreground'],
                ] as const
              ).map(([tierKey, label, count, cls]) => {
                const active = selectedTier === tierKey;
                return (
                  <button
                    key={tierKey}
                    type="button"
                    onClick={() => onSelectTier(active ? 'all' : tierKey)}
                    className={`rounded-xl border p-2.5 text-left transition ${cls} ${
                      active ? 'ring-2 ring-brand' : 'hover:opacity-90'
                    }`}
                  >
                    <div className="text-[11px] opacity-80">{label}</div>
                    <div className="mt-1 text-lg font-semibold">{count}</div>
                  </button>
                );
              })}
            </div>

            {/* Funnel Strip */}
            <div className="rounded-xl border border-border bg-muted/30 p-3">
              <div className="text-[11px] font-medium text-muted-foreground">全链路转化漏斗</div>
              <div className="mt-2 grid grid-cols-5 gap-1.5 text-center text-xs">
                {[
                  ['入池采集', summary.funnel.discovered],
                  ['已收藏', summary.funnel.shortlisted],
                  ['转改简历', summary.funnel.promoted],
                  ['已打招呼', summary.funnel.greetedOrQueued],
                  ['已投递', summary.funnel.applied],
                ].map(([label, val]) => (
                  <div key={String(label)} className="rounded-lg border border-border/60 bg-background px-2 py-1.5">
                    <div className="text-[10px] text-muted-foreground">{label}</div>
                    <div className="font-semibold text-foreground">{val}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Direction Horizontal Bars */}
            <div className="space-y-2 rounded-xl border border-border bg-background p-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>各求职方向匹配分布（点击可下钻）</span>
                <span>浅条=总数 / 深条=高适配(≥70)</span>
              </div>
              <div className="space-y-1.5">
                {summary.byDirection.map((dir) => {
                  const maxCount = Math.max(1, ...summary.byDirection.map((d) => d.count));
                  const totalPct = Math.round((dir.count / maxCount) * 100);
                  const highPct = Math.round((dir.highFitCount / maxCount) * 100);
                  const isSel = selectedDirection === dir.directionKey;
                  return (
                    <button
                      key={dir.directionKey}
                      type="button"
                      onClick={() => onSelectDirection(isSel ? 'all' : dir.directionKey)}
                      className={`w-full rounded-lg px-2 py-1 text-left transition ${
                        isSel ? 'bg-sky-50 ring-1 ring-sky-400 dark:bg-sky-950/40' : 'hover:bg-accent/50'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-foreground">{dir.directionName}</span>
                        <span className="text-[11px] text-muted-foreground">
                          {dir.count} 岗 · 高适配 {dir.highFitCount} · 均分 {dir.avgCompositeScore}
                        </span>
                      </div>
                      <div className="relative mt-1 h-2 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="absolute inset-y-0 left-0 rounded-full bg-sky-200 dark:bg-sky-900"
                          style={{ width: `${totalPct}%` }}
                        />
                        <div
                          className="absolute inset-y-0 left-0 rounded-full bg-sky-600"
                          style={{ width: `${highPct}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right 5 cols: Interactive 2D Quadrant SVG Scatter Plot */}
          <div className="flex flex-col justify-between rounded-xl border border-border bg-muted/30 p-3 lg:col-span-5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-foreground">价值四象限分布图（点击点/象限）</span>
              <span className="text-[11px] text-muted-foreground">
                X=综合分(≥{QUADRANT_X_THRESHOLD}) · Y=偏好分(≥{QUADRANT_Y_THRESHOLD})
              </span>
            </div>

            <div className="relative mt-2">
              <svg viewBox="0 0 320 220" className="h-48 w-full rounded-lg border border-border bg-card">
                {/* Top-left: stretch_high_value (X < 65, Y >= 60) */}
                <rect
                  x={0}
                  y={0}
                  width={xSplit}
                  height={ySplit}
                  className={
                    selectedQuadrant === 'stretch_high_value'
                      ? 'cursor-pointer fill-amber-100/80 dark:fill-amber-950/55'
                      : 'cursor-pointer fill-amber-50/80 dark:fill-amber-950/25'
                  }
                  onClick={() =>
                    onSelectQuadrant(selectedQuadrant === 'stretch_high_value' ? 'all' : 'stretch_high_value')
                  }
                />
                {/* Top-right: priority_target (X >= 65, Y >= 60) */}
                <rect
                  x={xSplit}
                  y={0}
                  width={320 - xSplit}
                  height={ySplit}
                  className={
                    selectedQuadrant === 'priority_target'
                      ? 'cursor-pointer fill-emerald-100/85 dark:fill-emerald-950/60'
                      : 'cursor-pointer fill-emerald-50/85 dark:fill-emerald-950/25'
                  }
                  onClick={() =>
                    onSelectQuadrant(selectedQuadrant === 'priority_target' ? 'all' : 'priority_target')
                  }
                />
                {/* Bottom-left: low_priority (X < 65, Y < 60) */}
                <rect
                  x={0}
                  y={ySplit}
                  width={xSplit}
                  height={220 - ySplit}
                  className={
                    selectedQuadrant === 'low_priority'
                      ? 'cursor-pointer fill-zinc-200/80 dark:fill-zinc-800/70'
                      : 'cursor-pointer fill-zinc-50/80 dark:fill-zinc-900/45'
                  }
                  onClick={() =>
                    onSelectQuadrant(selectedQuadrant === 'low_priority' ? 'all' : 'low_priority')
                  }
                />
                {/* Bottom-right: high_fit_low_pref (X >= 65, Y < 60) */}
                <rect
                  x={xSplit}
                  y={ySplit}
                  width={320 - xSplit}
                  height={220 - ySplit}
                  className={
                    selectedQuadrant === 'high_fit_low_pref'
                      ? 'cursor-pointer fill-sky-100/80 dark:fill-sky-950/55'
                      : 'cursor-pointer fill-sky-50/80 dark:fill-sky-950/25'
                  }
                  onClick={() =>
                    onSelectQuadrant(selectedQuadrant === 'high_fit_low_pref' ? 'all' : 'high_fit_low_pref')
                  }
                />

                {/* Threshold Grid Lines */}
                <line x1={xSplit} y1={0} x2={xSplit} y2={220} className="stroke-border" strokeDasharray="3 3" />
                <line x1={0} y1={ySplit} x2={320} y2={ySplit} className="stroke-border" strokeDasharray="3 3" />

                {/* Corner Labels */}
                <text x={8} y={14} fontSize={9} className="fill-amber-800 dark:fill-amber-300">
                  高价值可冲 ({summary.quadrantCounts.stretch_high_value})
                </text>
                <text x={xSplit + 6} y={14} fontSize={9} fontWeight="bold" className="fill-emerald-800 dark:fill-emerald-300">
                  优先冲刺 ({summary.quadrantCounts.priority_target})
                </text>
                <text x={8} y={210} fontSize={9} className="fill-muted-foreground">
                  暂低优 ({summary.quadrantCounts.low_priority})
                </text>
                <text x={xSplit + 6} y={210} fontSize={9} className="fill-sky-800 dark:fill-sky-300">
                  条件待议 ({summary.quadrantCounts.high_fit_low_pref})
                </text>

                {/* Job Points */}
                {summary.points.slice(0, 120).map((pt) => {
                  const cx = Math.max(8, Math.min(312, Math.round((pt.xScore / 100) * 320)));
                  const cy = Math.max(18, Math.min(206, Math.round(220 - (pt.yScore / 100) * 220)));
                  const isSelected = pt.jobId === selectedJobId;
                  const meta = QUADRANT_META[pt.quadrant];
                  return (
                    <circle
                      key={pt.jobId}
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 6.5 : pt.hasAiReview ? 5 : 4}
                      fill={isSelected ? undefined : meta.dotColor}
                      strokeWidth={isSelected ? 2 : 1.2}
                      className={
                        isSelected
                          ? 'cursor-pointer fill-foreground stroke-background transition-transform'
                          : 'cursor-pointer stroke-background transition-transform'
                      }
                      onMouseEnter={() => setHoveredPointId(pt.jobId)}
                      onMouseLeave={() => setHoveredPointId(null)}
                      onClick={() => onSelectJob(pt.jobId)}
                    />
                  );
                })}
              </svg>
            </div>

            <div className="mt-2 min-h-[34px] rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] text-foreground">
              {hoveredPoint ? (
                <span>
                  <strong className="text-foreground">{hoveredPoint.title}</strong> · {hoveredPoint.company}{' '}
                  （综合 {hoveredPoint.xScore} / 偏好 {hoveredPoint.yScore}
                  {hoveredPoint.salaryMidK ? ` · 约${hoveredPoint.salaryMidK}K` : ''}）
                </span>
              ) : (
                <span className="text-muted-foreground">
                  悬停散点查看岗位，点击散点直达详情，点击象限背景区域按象限过滤。
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
