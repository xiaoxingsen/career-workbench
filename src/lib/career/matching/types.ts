import type { TargetDirectionView } from '../materials-types';

export type MatchDimensionId =
  | 'resume_evidence'
  | 'direction_fit'
  | 'material_potential'
  | 'preference_fit';

export interface MatchLensWeights {
  resume_evidence: number;
  direction_fit: number;
  material_potential: number;
  preference_fit: number;
}

export interface MatchLensPreferenceOverrides {
  minSalaryK?: number;
  preferredCities?: string[];
  workModes?: string[];
  companyStages?: string[];
  mustIncludeKeywords?: string[];
  excludeKeywords?: string[];
}

export interface MatchLensView {
  id: string;
  userId?: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  isDefault: boolean;
  weights: MatchLensWeights;
  directionBoost: string[];
  preferenceOverrides: MatchLensPreferenceOverrides;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CareerProfileStored {
  /** User-authored or AI-refined positioning headline, e.g. "AI Agent / 大模型B端产品经理（5年）". */
  headline: string;
  /** Primary target role / direction key. */
  primaryDirectionKey: string;
  /** Secondary directions or domain focuses. */
  secondaryDirectionKeys: string[];
  /** Target cities (empty means flexible). */
  preferredCities: string[];
  /** Expected monthly salary range in K (RMB). */
  targetSalaryMinK: number;
  targetSalaryMaxK: number;
  /** Preferred work modes (e.g. "现场", "混合", "远程"). */
  workModes: string[];
  /** Preferred company stage or size (e.g. "B轮及以上", "大厂AI部门", "高速成长创业公司"). */
  companyStages: string[];
  /** Target industries / tracks. */
  targetIndustries: string[];
  /** User-confirmed highlight strengths (must only cite confirmed master facts or user edits). */
  coreStrengths: string[];
  /** Constraints / hard dealbreakers for discovery & evaluation. */
  dealbreakers: string[];
  /** Optional confirmed years of experience override (null = auto-inferred). */
  yearsExperienceOverride: number | null;
  /** Optional AI-refined career positioning summary (fact-grounded). */
  aiSummary: string;
  /** Confirmed fact IDs that back the AI summary / coreStrengths. */
  groundedFactIds: string[];
  /** ISO timestamp when AI refinement ran. */
  aiRefinedAt: string | null;
  /** ISO timestamp of last manual save. */
  updatedAt: string | null;
}

export interface CareerProfileFactSnapshot {
  confirmedFactCount: number;
  masterRevision: number;
  topSkills: string[];
  inferredYears: number | null;
  recentCompanies: string[];
  recentTitles: string[];
  learningSkills: string[];
  activeDirections: Array<{
    key: string;
    name: string;
    keywords: string[];
    confirmed: boolean;
  }>;
  materialSummary: {
    totalMaterials: number;
    byPositioning: Record<string, number>;
    topTags: string[];
  };
}

export interface CareerProfileView {
  stored: CareerProfileStored;
  snapshot: CareerProfileFactSnapshot;
}

export interface JobDimensionScore {
  id: MatchDimensionId;
  label: string;
  score: number;
  weight: number;
  weightedContribution: number;
  summary: string;
  highlights: string[];
  gaps: string[];
  /** True when the dimension relies on unconfirmed reference materials or skills in progress rather than confirmed master facts. */
  isPotentialOnly: boolean;
}

export interface JobAiSemanticReview {
  verdict: 'strong_go' | 'worth_tailoring' | 'stretch' | 'skip';
  verdictLabel: string;
  scoreAdjustment: number;
  rationale: string;
  matchedStrengths: string[];
  keyRisks: string[];
  suggestedAngle: string;
  recommendedDirectionKey: string;
  recommendedMaterialIds: string[];
  modelUsed: string;
  reviewedAt: string;
}

export type DiscoveryQuadrant =
  | 'priority_target'
  | 'high_fit_low_pref'
  | 'stretch_high_value'
  | 'low_priority';

export interface JobLensEvaluation {
  lensId: string;
  lensName: string;
  /** Weighted composite score across the active lens's 4 dimensions (0-100). */
  compositeScore: number;
  /** Base confirmed-resume evidence score (0-100), identical to job.matchScore and never inflated by materials. */
  resumeEvidenceScore: number;
  /** Separate potential score (0-100) reflecting target direction & reference material alignment. */
  potentialScore: number;
  /** Preference fit score (0-100) for salary, city, work mode, company/keyword rules. */
  preferenceScore: number;
  /** Best matched direction key & label for this job. */
  bestDirectionKey: string;
  bestDirectionName: string;
  /** Up to 3 recommended reference materials (explicitly isolated as potential only). */
  recommendedMaterials: Array<{
    id: string;
    title: string;
    positioning: string;
    reason: string;
  }>;
  dimensions: JobDimensionScore[];
  quadrant: DiscoveryQuadrant;
  salaryMidK: number | null;
  aiReview: JobAiSemanticReview | null;
}

export interface DiscoveryVisualDirectionStat {
  directionKey: string;
  directionName: string;
  count: number;
  highFitCount: number;
  avgCompositeScore: number;
}

export interface DiscoveryVisualPoint {
  jobId: string;
  company: string;
  title: string;
  platform: string;
  status: string;
  xScore: number;
  yScore: number;
  salaryMidK: number | null;
  quadrant: DiscoveryQuadrant;
  bestDirectionKey: string;
  hasAiReview: boolean;
}

export interface DiscoveryVisualSummary {
  lensId: string;
  lensName: string;
  total: number;
  tiers: {
    priority: number; // >= 75
    tailorable: number; // 55..74
    exploratory: number; // < 55
    filtered: number;
  };
  funnel: {
    discovered: number;
    shortlisted: number;
    promoted: number;
    greetedOrQueued: number;
    applied: number;
  };
  byDirection: DiscoveryVisualDirectionStat[];
  quadrantCounts: Record<DiscoveryQuadrant, number>;
  points: DiscoveryVisualPoint[];
  directionsMeta: Array<Pick<TargetDirectionView, 'key' | 'name' | 'confirmed'>>;
}
