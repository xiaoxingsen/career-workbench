import { inspectRewriteRisks } from '../model';
import { extractNumbers, normalize } from '../text';
import { findMetricPlaceholders, stripMetricPlaceholders } from './pm-rubric';
import type { ContextMaterialItem } from './types';
import type { DraftClarification, Fact, ProposalClaim, ProposalRiskCode, ProposalRiskFlag, RewriteDepth } from '../types';

export const SEVERE_RISK_CODES = new Set<ProposalRiskCode>([
  'external_metric_leak',
  'ungrounded_claim',
  'role_upgraded',
  'delivery_upgraded',
  'jd_verbatim_copy',
]);

export interface VerifyHonestyInput {
  original: string;
  suggested: string;
  jdText?: string;
  isSkillFusion?: boolean;
  rewriteDepth?: RewriteDepth;
  personalFacts?: Fact[];
  clarifications?: DraftClarification[];
  materials?: ContextMaterialItem[];
  claims?: ProposalClaim[];
}

/**
 * Code-enforced honesty & attribution firewall calibrated by `rewriteDepth`:
 * - `faithful`: strict original parity + auto-retry eligible severe flags.
 * - `enrich`: allows scope/detail elaboration backed by `verified_work`, still flags role/delivery escalation & unbacked numbers as review cues.
 * - `elevate`: allows mechanism grafting from blueprints, requires explicit `[建议核填...]` placeholders instead of hidden fake numbers, and guards against `external_metric_leak`.
 */
export function verifyProposalHonesty(input: VerifyHonestyInput): ProposalRiskFlag[] {
  const depth: RewriteDepth = input.rewriteDepth ?? 'faithful';
  const placeholders = findMetricPlaceholders(input.suggested);
  const cleanedForNumCheck = placeholders.length > 0 ? stripMetricPlaceholders(input.suggested) : input.suggested;

  const baseFlags = inspectRewriteRisks(input.original, cleanedForNumCheck, {
    isSkillFusion: input.isSkillFusion,
    jdText: input.jdText,
  });

  const personalSourceTexts: string[] = [input.original];
  const personalSourceMap = new Map<string, string>();
  const verifiedMaterialIds = new Set<string>();
  const externalMaterialIds = new Set<string>();
  const externalTexts: string[] = [];

  for (const f of input.personalFacts ?? []) {
    personalSourceTexts.push(f.text);
    personalSourceMap.set(f.id, f.text);
  }
  for (const c of input.clarifications ?? []) {
    const combined = `${c.question} ${c.answer}`;
    personalSourceTexts.push(combined);
    personalSourceMap.set(c.id, combined);
  }
  for (const m of input.materials ?? []) {
    const mText = `${m.title} ${m.summary} ${m.learningNotes} ${m.contentSnippet}`;
    if (m.positioning === 'verified_work') {
      personalSourceTexts.push(mText);
      personalSourceMap.set(m.id, mText);
      verifiedMaterialIds.add(m.id);
    } else {
      externalTexts.push(mText);
      personalSourceMap.set(m.id, mText);
      externalMaterialIds.add(m.id);
    }
  }

  const personalNums = new Set(personalSourceTexts.flatMap((t) => extractNumbers(t)));
  const externalNums = new Set(externalTexts.flatMap((t) => extractNumbers(t)));
  const suggestedNums = extractNumbers(cleanedForNumCheck);

  const flags: ProposalRiskFlag[] = baseFlags.filter((flag) => {
    if (depth === 'elevate' && (flag.code === 'scope_changed' || flag.code === 'topic_drift')) {
      return false;
    }
    if (depth === 'enrich' && flag.code === 'scope_changed' && verifiedMaterialIds.size > 0) {
      return false;
    }
    if (flag.code !== 'number_changed') return true;
    const hasClarificationOrExtra = (input.clarifications?.length ?? 0) > 0 || verifiedMaterialIds.size > 0;
    if (!hasClarificationOrExtra) return true;
    return suggestedNums.some((n) => !personalNums.has(n));
  });

  if (placeholders.length > 0) {
    flags.push({
      code: 'placeholder_unfilled',
      label: '含待核填量化占位符',
      detail: `定稿前请根据真实量级手工核填或删除占位符：${placeholders.join('、')}`,
    });
  }

  // 2. External metric leak detection (strict in all depths: never silently steal blueprint numbers)
  const leakedNums = suggestedNums.filter((n) => !personalNums.has(n) && externalNums.has(n));
  if (leakedNums.length > 0) {
    flags.push({
      code: 'external_metric_leak',
      label: '疑似偷渡外部参考素材指标',
      detail: `改写中出现了非本人参与参考素材里的数字（${[...new Set(leakedNums)].join('、')}），严禁将他司/外部案例指标写成个人成果。`,
    });
  }

  // 3. Claim-level provenance verification (strict in faithful/enrich; elevate permits blueprint mechanism claims when backed by materials)
  if (input.claims && input.claims.length > 0) {
    const claimProblems: string[] = [];
    for (const claim of input.claims) {
      if (!claim.evidenceRefs || claim.evidenceRefs.length === 0) {
        if (claim.actor === 'candidate' && depth === 'faithful') {
          claimProblems.push(`个人主张「${claim.text.slice(0, 24)}」缺少证据引用`);
        }
        continue;
      }

      let hasPersonalBacking = false;
      let hasAnyValidSource = false;
      for (const ref of claim.evidenceRefs) {
        const sourceText = personalSourceMap.get(ref.sourceId);
        if (!sourceText) {
          claimProblems.push(`引用了未授权或不存在的来源 ID（${ref.sourceId}）`);
          continue;
        }
        hasAnyValidSource = true;
        if (
          ref.sourceKind === 'master_fact' ||
          ref.sourceKind === 'clarification' ||
          verifiedMaterialIds.has(ref.sourceId)
        ) {
          hasPersonalBacking = true;
        }
        if (depth === 'faithful' && ref.excerpt && ref.excerpt.trim().length >= 4) {
          const normSource = normalize(sourceText);
          const normExcerpt = normalize(ref.excerpt).slice(0, 24);
          if (normExcerpt.length >= 4 && !normSource.includes(normExcerpt)) {
            claimProblems.push(`引文「${ref.excerpt.slice(0, 20)}」未能在对应原文中找到`);
          }
        }
      }

      if (claim.actor === 'candidate' && !hasPersonalBacking && (depth === 'faithful' || !hasAnyValidSource)) {
        const onlyExternal = claim.evidenceRefs.every((r) => externalMaterialIds.has(r.sourceId));
        claimProblems.push(
          onlyExternal
            ? `个人主张「${claim.text.slice(0, 24)}」仅引用了外部参考素材，不能直接作为本人工作业绩`
            : `个人主张「${claim.text.slice(0, 24)}」缺少本人事实依据`,
        );
      }
    }

    if (claimProblems.length > 0) {
      flags.push({
        code: 'ungrounded_claim',
        label: '主张依据不足或引用越界',
        detail: claimProblems.slice(0, 2).join('；'),
      });
    }
  }

  return flags;
}

export function hasSevereRisk(flags: ProposalRiskFlag[]): boolean {
  return flags.some((f) => SEVERE_RISK_CODES.has(f.code));
}
