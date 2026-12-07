import type { MaterialPositioning } from '../materials-types';
import type { DraftClarification, Fact, ProposalClaim, ProposalRiskFlag, Requirement, RewriteDepth } from '../types';

export interface PromptPackStages {
  select?: string;
  clarify?: string;
  rewrite?: string;
  review?: string;
  depthFaithful?: string;
  depthEnrich?: string;
  depthElevate?: string;
}

export interface PromptWritingGuard {
  bannedWords: string[];
  preferredVerbs: string[];
  strictNoFabricatedMetric: boolean;
}

export interface PromptPackOptions {
  enableDeepReview: boolean;
  autoRetryOnSevereRisk: boolean;
  includeGlobalSkeleton: boolean;
  maxMaterials: number;
  layoutStyle: 'cn_project' | 'global_bullet';
}

export interface PromptPackView {
  id: string;
  key: string;
  name: string;
  description: string;
  builtin: boolean;
  directionKey: string;
  stages: PromptPackStages;
  writingGuard: PromptWritingGuard;
  options: PromptPackOptions;
  isDefault: boolean;
  sortOrder: number;
  updatedAt: string;
}

export interface EffectivePromptPack extends PromptPackView {
  effectiveStages: Required<PromptPackStages>;
}

export interface ContextMaterialItem {
  id: string;
  title: string;
  category: string;
  sourceGroup: string;
  positioning: MaterialPositioning;
  permissionLabel: string;
  summary: string;
  learningNotes: string;
  contentSnippet: string;
  relPath?: string;
  domains: string[];
  linkedGroups?: string[];
  linkedFactIds?: string[];
  matchedBy?: 'linked_fact' | 'linked_group' | 'jd_recommend' | 'manual';
  matchScore?: number;
  matchReasons?: string[];
}

export interface PersonalCandidateItem {
  factId: string;
  section: string;
  group: string;
  text: string;
  delivery: Fact['delivery'];
  inDraft: boolean;
  matchedBy: 'in_draft' | 'direct_concept' | 'material_term_expansion' | 'manual';
  matchReasons: string[];
  score: number;
}

export interface ResumeSkeleton {
  summary: string;
  skills: string[];
  experiences: Array<{ section: string; group: string }>;
}

export interface InvestigatePrepareResult {
  requirement: Requirement;
  personalCandidates: PersonalCandidateItem[];
  materialCandidates: ContextMaterialItem[];
  expandedTerms: string[];
  clarifications: DraftClarification[];
  skeleton: ResumeSkeleton;
  recommendedDepth?: RewriteDepth;
  depthRecommendationReason?: string;
}

export type InvestigateRunResult =
  | {
      status: 'proposal';
      proposalId: string;
      note: string;
      rewriteDepth?: RewriteDepth;
      elaboratedPoints?: string[];
      defenseTip?: string;
      claims: ProposalClaim[];
      riskFlags: ProposalRiskFlag[];
      usedMaterials: Array<{ id: string; title: string; positioning: string }>;
      retriedForRisk: boolean;
    }
  | {
      status: 'needs_clarify';
      clarification: {
        requirementId: string;
        group: string;
        question: string;
        reason: string;
        targetFactId?: string;
        suggestedMetrics?: string[];
      };
      note: string;
    }
  | {
      status: 'gap';
      note: string;
      missingConcepts: string[];
      suggestedAction: 'learn_skill' | 'draft_study';
      recommendedMaterialIds: string[];
    };
