'use client';

import { useState } from 'react';
import { AlertTriangle, BookOpen, Check, ChevronDown, ChevronRight, ExternalLink, MessageSquareText, Pencil, ShieldAlert, X } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { MATERIAL_ROLE_BADGE, type MaterialPositioning } from '@/lib/career/materials-types';
import { REWRITE_DEPTH_PRESETS } from '@/lib/career/optimizer/pm-rubric';
import type { RewriteDepth, RewriteProposal } from '@/lib/career/types';

interface ProposalCardProps {
  proposal: RewriteProposal;
  busy?: boolean;
  onDecide: (params: { proposalId: string; action: 'accept' | 'edit' | 'reject'; editedText?: string; confirmRisk?: boolean }) => Promise<void>;
  onPracticeSentence: (text: string, group: string, section: string) => void;
  onInspectMaterial?: (materialId: string) => void;
}

const STYLE_BADGE: Record<RewriteProposal['style'], string> = {
  batch: '整稿建议',
  clear: '更精炼',
  quantify: '补量化',
  star: 'STAR 法则',
  jd: '贴合 JD',
  skill_fusion: '新技能融合',
  investigate: '按岗查证',
};

const ACTOR_LABEL: Record<'candidate' | 'team' | 'reference_only', string> = {
  candidate: '本人动作',
  team: '团队背景',
  reference_only: '仅参考术语',
};

export function ProposalCard({ proposal, busy, onDecide, onPracticeSentence, onInspectMaterial }: ProposalCardProps) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(proposal.suggested);
  const [confirmingRisk, setConfirmingRisk] = useState(false);
  const [showProvenance, setShowProvenance] = useState(false);

  const depth: RewriteDepth = proposal.rewriteDepth ?? 'faithful';
  const blockingRisks = proposal.riskFlags.filter((f) => f.code !== 'placeholder_unfilled');
  const hasBlockingRisk = blockingRisks.length > 0;
  const hasRisk = proposal.riskFlags.length > 0;
  const isDecided = proposal.status !== 'pending';
  const hasProvenance =
    (proposal.claims?.length ?? 0) > 0 ||
    (proposal.usedMaterials?.length ?? 0) > 0 ||
    (proposal.unresolved?.length ?? 0) > 0;

  return (
    <div
      className={`rounded-lg border p-3 text-xs transition-colors ${
        hasBlockingRisk && !isDecided
          ? 'border-red-300 bg-red-50/40 dark:border-red-900/60 dark:bg-red-950/20'
          : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950'
      }`}
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`rounded px-1.5 py-0.5 font-medium ${
              depth === 'elevate'
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                : depth === 'enrich'
                  ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
            }`}
          >
            {REWRITE_DEPTH_PRESETS[depth].shortLabel}
          </span>
          <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            {STYLE_BADGE[proposal.style] ?? 'AI 建议'}
          </span>
          <span className="text-zinc-500">{proposal.group.slice(0, 22)}</span>
        </div>
        {isDecided && (
          <span
            className={`rounded px-1.5 py-0.5 font-medium ${
              proposal.status === 'rejected'
                ? 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
            }`}
          >
            {proposal.status === 'rejected' ? '已拒绝' : proposal.status === 'edited' ? '已手改采纳' : '已采纳'}
          </span>
        )}
      </div>

      {hasRisk && (
        <div className="mb-2 space-y-1">
          {proposal.riskFlags.map((flag, idx) => {
            const isPlaceholder = flag.code === 'placeholder_unfilled';
            return (
              <div
                key={`${flag.code}-${idx}`}
                className={`flex items-start gap-1.5 rounded px-2 py-1 ${
                  isPlaceholder
                    ? 'bg-amber-100/80 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                    : 'bg-red-100/90 text-red-800 dark:bg-red-950/70 dark:text-red-200'
                }`}
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <div>
                  <span className="font-semibold">
                    {isPlaceholder ? '占位提醒：' : '风险提示：'}
                    {flag.label}
                  </span>
                  <span className="ml-1 opacity-90">{flag.detail}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="rounded border border-red-200/70 bg-red-50/70 px-2 py-1.5 text-zinc-700 dark:border-red-900/40 dark:bg-red-950/30 dark:text-zinc-300">
          <span className="mr-1.5 font-medium text-red-700 dark:text-red-300">原句</span>
          <span>{proposal.original}</span>
        </div>
        <div className="rounded border border-emerald-200/80 bg-emerald-50/70 px-2 py-1.5 text-zinc-900 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-zinc-100">
          <span className="mr-1.5 font-medium text-emerald-700 dark:text-emerald-300">建议</span>
          <span>{proposal.finalText ?? proposal.suggested}</span>
        </div>
      </div>

      <p className="mt-1.5 text-zinc-500">
        理由：{proposal.reason}
        {proposal.retriedForRisk && (
          <span className="ml-1.5 rounded bg-sky-100 px-1 py-0.5 text-[10px] text-sky-700 dark:bg-sky-950 dark:text-sky-300">
            风控已自动纠偏
          </span>
        )}
      </p>

      {proposal.elaboratedPoints && proposal.elaboratedPoints.length > 0 && (
        <div className="mt-1.5 rounded bg-sky-50/70 px-2 py-1.5 text-[11px] text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
          <div className="font-semibold">本次补全 / 嫁接要点：</div>
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
            {proposal.elaboratedPoints.map((pt, idx) => (
              <li key={idx}>{pt}</li>
            ))}
          </ul>
        </div>
      )}

      {proposal.defenseTip && (
        <div className="mt-1.5 rounded border border-amber-200 bg-amber-50/70 px-2 py-1.5 text-[11px] text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <span className="font-semibold">面试追问备忘（圆场底牌）：</span>
          <span>{proposal.defenseTip}</span>
        </div>
      )}

      {proposal.usedMaterials && proposal.usedMaterials.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {proposal.usedMaterials.map((m) =>
            onInspectMaterial ? (
              <button
                key={m.id}
                type="button"
                onClick={() => onInspectMaterial(m.id)}
                className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                <span>{(MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned).shortLabel}</span>
                <span>{m.title}</span>
                <ExternalLink className="h-2.5 w-2.5 opacity-60" />
              </button>
            ) : (
              <Link
                key={m.id}
                href={`/career/materials?mat=${encodeURIComponent(m.id)}`}
                className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                <span>{(MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned).shortLabel}</span>
                <span>{m.title}</span>
                <ExternalLink className="h-2.5 w-2.5 opacity-60" />
              </Link>
            ),
          )}
        </div>
      )}

      {hasProvenance && (
        <div className="mt-1.5 rounded border border-zinc-200/70 bg-zinc-50/70 px-2 py-1 dark:border-zinc-800 dark:bg-zinc-900/40">
          <button
            type="button"
            onClick={() => setShowProvenance((v) => !v)}
            className="flex w-full items-center gap-1 text-left text-[11px] font-medium text-zinc-700 hover:text-zinc-950 dark:text-zinc-300"
          >
            {showProvenance ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            <BookOpen className="h-3 w-3 text-sky-600" />
            <span>依据与出处</span>
            {proposal.claims && proposal.claims.length > 0 && (
              <span className="text-[10px] text-zinc-400">({proposal.claims.length} 条主张)</span>
            )}
          </button>
          {showProvenance && (
            <div className="mt-1.5 space-y-1.5 border-t border-zinc-200/70 pt-1.5 text-[11px] dark:border-zinc-800">
              {proposal.claims?.map((c, idx) => (
                <div key={idx} className="rounded bg-white p-1.5 dark:bg-zinc-950">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="rounded bg-zinc-100 px-1 text-[10px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {ACTOR_LABEL[c.actor]}
                    </span>
                    <span className="font-medium text-zinc-800 dark:text-zinc-200">{c.text}</span>
                  </div>
                  {c.evidenceRefs.map((ref, rIdx) => (
                    <div key={rIdx} className="mt-0.5 pl-2 text-[10px] text-zinc-500">
                      · [{ref.label || ref.sourceKind}] {ref.excerpt ? `“${ref.excerpt}”` : ref.sourceId}
                    </div>
                  ))}
                </div>
              ))}
              {proposal.usedMaterials && proposal.usedMaterials.length > 0 && (
                <div className="text-[10px] text-zinc-500">
                  参考素材：{proposal.usedMaterials.map((m) => `《${m.title}》(${m.positioning})`).join('、')}
                </div>
              )}
              {proposal.unresolved && proposal.unresolved.length > 0 && (
                <div className="text-[10px] text-amber-700 dark:text-amber-300">
                  未证实保留缺口：{proposal.unresolved.join('；')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {proposal.reviewerCritique && (
        <div className="mt-1.5 flex items-start gap-1.5 rounded border border-amber-200/80 bg-amber-50/70 px-2 py-1 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div>
            <span className="font-semibold">招聘官审稿：</span>
            <span>{proposal.reviewerCritique}</span>
          </div>
        </div>
      )}

      {proposal.interviewQuestion && (
        <div className="mt-1.5 rounded bg-sky-50/70 px-2 py-1 text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
          <span className="font-semibold">面试可能追问：</span>
          <span>{proposal.interviewQuestion}</span>
        </div>
      )}

      {editing ? (
        <div className="mt-2 space-y-2">
          <Textarea rows={3} value={draftText} onChange={(e) => setDraftText(e.target.value)} className="text-xs" />
          <div className="flex gap-1.5">
            <Button
              size="xs"
              disabled={busy || !draftText.trim()}
              onClick={async () => {
                await onDecide({ proposalId: proposal.id, action: 'edit', editedText: draftText, confirmRisk: true });
                setEditing(false);
              }}
            >
              保存并采纳
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {!isDecided && (
            <>
              {confirmingRisk ? (
                <div className="flex flex-wrap items-center gap-1.5 rounded border border-red-300 bg-red-50 px-2 py-1 dark:border-red-900 dark:bg-red-950/60">
                  <span className="text-red-700 dark:text-red-300">含风险提示，确认无误并入稿？</span>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={busy}
                    onClick={async () => {
                      await onDecide({ proposalId: proposal.id, action: 'accept', confirmRisk: true });
                      setConfirmingRisk(false);
                    }}
                  >
                    确认采纳
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setConfirmingRisk(false)}>
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    if (hasBlockingRisk) setConfirmingRisk(true);
                    else void onDecide({ proposalId: proposal.id, action: 'accept' });
                  }}
                >
                  <Check className="mr-1 h-3 w-3" />
                  采纳
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setDraftText(proposal.suggested);
                  setEditing(true);
                }}
              >
                <Pencil className="mr-1 h-3 w-3" />
                手改
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void onDecide({ proposalId: proposal.id, action: 'reject' })}
              >
                <X className="mr-1 h-3 w-3" />
                拒绝
              </Button>
            </>
          )}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-sky-700 hover:text-sky-800 dark:text-sky-300"
            onClick={() => onPracticeSentence(proposal.finalText ?? proposal.suggested, proposal.group, proposal.section)}
          >
            <MessageSquareText className="mr-1 h-3 w-3" />
            拿这句练面试
          </Button>
        </div>
      )}
    </div>
  );
}
