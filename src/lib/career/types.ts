/**
 * Shared types for the career workbench (母简历 → 岗位稿 → 投递定稿 → 模拟面试).
 *
 * Naming follows the implementation plan:
 *   母稿修订 master revision · 岗位 job · 公司资料 company research ·
 *   岗位草稿 draft · 投递定稿 final · 面试会话 interview session
 */

/** How a paragraph proves it was delivered. Never invented: read off the text, or corrected by the user. */
export type DeliveryState = 'live' | 'pilot' | 'prototype' | 'plan' | 'learning' | 'unknown';

/** One place a paragraph was found in the user's materials. */
/** The note a paragraph carries once the user settled a conflict on this wording. */
export const APPROVED_NOTE = '你已核准这种写法';
/** The note a paragraph carries once the user rewrote it themselves on the master résumé page. */
export const EDITED_NOTE = '你修改过';

export interface FactSource {
  /** File name as the user knows it, e.g. `肖凯产品经理.docx`, or `手工粘贴`. */
  file: string;
  /** Position inside that file, e.g. `第 12 段`, `表格 2 第 1 行`, `第 3 行`. */
  location: string;
  /** Last-modified time of the file, ISO. Decides which wording counts as the most recent. */
  modifiedAt?: string;
}

/** Structured attributes parsed from a header line such as `顺丰 | 产品经理 | 2024.07—至今`. */
export interface EntryMeta {
  org: string;
  title: string;
  /** ISO-like `YYYY.MM` strings, lower precision kept as written. Empty when not found. */
  start: string;
  end: string;
  current: boolean;
  /**
   * Set when the heading itself says the stint was an internship ("售前工程师（实习）").
   * The duties never decide this: a full-time role that trains interns is not one.
   */
  internship?: boolean;
}

export type FactKind = 'field' | 'header' | 'bullet';

/** One paragraph of the master resume. The unit of selection, provenance and confirmation. */
export interface Fact {
  /** Stable per content within a revision; preserved when the user edits the text in place. */
  id: string;
  /** Section name, normalised through SECTION_ALIASES, e.g. `工作经历`. */
  section: string;
  /** The experience or entry the paragraph belongs to, e.g. `顺丰速运 | 产品经理 | 2024.07—至今`. */
  group: string;
  /** The heading as printed in the source file. Two files word one experience differently, so this is what ties their paragraphs together. */
  block: string;
  kind: FactKind;
  text: string;
  /** User-managed labels, used by local selection alongside the text itself. */
  tags: string[];
  /** Only confirmed paragraphs may enter an automatic draft. */
  confirmed: boolean;
  /** Confirmed on the user's behalf from the most recent wording, pending their review. Never exported as final. */
  provisional?: boolean;
  /** Why a paragraph is (not) confirmed, shown in the UI. */
  note?: string;
  /** Set when the user resolved a conflict in favour of another wording. Hidden from generation. */
  archived?: boolean;
  delivery: DeliveryState;
  /** Numbers with their units exactly as written, e.g. `13 名`, `4.5 天`. Used to keep rewrites honest. */
  numbers: string[];
  sources: FactSource[];
  /** Present on header facts when the line could be parsed. */
  entry?: EntryMeta;
}

export type ConflictType = 'title' | 'date' | 'field' | 'metric';

export interface ConflictCandidate {
  factIds: string[];
  text: string;
  sources: FactSource[];
}

/** Two or more wordings of the same fact in the materials that the user has not reconciled yet. */
export interface Conflict {
  id: string;
  type: ConflictType;
  /** The experience or field the wording disagrees about. */
  subject: string;
  candidates: ConflictCandidate[];
  /** The one candidate the user confirmed. */
  chosenFactId?: string;
}

export interface MasterRevision {
  revision: number;
  facts: Fact[];
  conflicts: Conflict[];
  note: string;
  createdAt: string;
}

/** A requirement clause cut out of the JD. `text` is always the original sentence. */
export interface Requirement {
  id: string;
  /** 职责 = what the job does; 硬性要求 = must have; 加分项 = nice to have. */
  kind: '职责' | '硬性要求' | '加分项';
  text: string;
  /** Requirement-specific concepts found in the clause, e.g. `客服`, `原型`. */
  concepts: string[];
  /** True when the user manually changed `kind`, so future JD/rescore preserves the override if text matches. */
  manualKind?: boolean;
}

export interface JdRevision {
  version: number;
  jd: string;
  savedAt: string;
}

export interface CompanySource {
  url: string;
  title: string;
  readAt: string;
  excerpt: string;
  /** true when the page is on a domain we could tie to the company by more than a name match. */
  official: boolean;
}

export type ResearchStatus = 'official' | 'candidates' | 'unverified' | 'failed' | 'skipped';

export interface CompanyResearch {
  status: ResearchStatus;
  /** ISO time the page was actually read; frozen with each draft. */
  readAt?: string;
  /** What the company does, in the site's own words, trimmed for matching. */
  background: string;
  sources: CompanySource[];
  /** Candidates the user may pick from when only a name match was possible. */
  candidates: { url: string; title: string }[];
  message: string;
}

export interface Job {
  id: string;
  company: string;
  title: string;
  jd: string;
  link: string;
  requirements: Requirement[];
  jdRevisions?: JdRevision[];
  research: CompanyResearch;
  createdAt: string;
  updatedAt: string;
}

/** How one requirement is answered by the user's material. */
export type EvidenceType = 'direct' | 'transferable' | 'gap';

export interface Pick {
  factId: string;
  /** The sentence as it appears in the draft. Equals the original unless the user or the model changed it. */
  text: string;
  /** Original master text, so 换回原文 never needs a round trip. */
  original: string;
  /** Requirement ids this paragraph answers. Empty for identity, education and employer lines. */
  requirementIds: string[];
  reason: string;
  /** Set when the user replaced an automatic choice with this paragraph. */
  pinned?: boolean;
}

export interface EvidenceCandidate {
  factId: string;
  matchType: 'direct' | 'transferable';
  score: number;
  matchedConcepts: string[];
  backgroundHits: string[];
  reason: string;
}

export interface Evidence {
  requirementId: string;
  type: EvidenceType;
  factIds: string[];
  note: string;
  candidates?: EvidenceCandidate[];
  backgroundInfluenced?: boolean;
}

export type ProposalRiskCode =
  | 'number_changed'
  | 'negation_changed'
  | 'scope_changed'
  | 'delivery_upgraded'
  | 'role_upgraded'
  | 'ownership_upgraded'
  | 'topic_drift'
  | 'cross_time_skill_fusion'
  | 'jd_verbatim_copy'
  | 'external_metric_leak'
  | 'ungrounded_claim'
  | 'placeholder_unfilled';

export interface ProposalRiskFlag {
  code: ProposalRiskCode;
  label: string;
  detail: string;
}

export type RewriteDepth = 'faithful' | 'enrich' | 'elevate';

export interface StretchLedgerEntry {
  factId: string;
  section: string;
  group: string;
  depth: 'enrich' | 'elevate';
  original: string;
  finalText: string;
  elaboratedPoints: string[];
  defenseTip?: string;
  usedMaterials: Array<{ id: string; title: string; positioning: string; relPath?: string }>;
  proposalId?: string;
  decidedAt?: string;
  updatedAt: string;
}

export type ProposalStyle = 'batch' | 'clear' | 'quantify' | 'star' | 'jd' | 'skill_fusion' | 'investigate';

export interface EvidenceRef {
  sourceKind: 'master_fact' | 'clarification' | 'reference_material';
  sourceId: string;
  label: string;
  excerpt: string;
}

export interface ProposalClaim {
  text: string;
  actor: 'candidate' | 'team' | 'reference_only';
  evidenceRefs: EvidenceRef[];
}

export interface DraftClarification {
  id: string;
  requirementId?: string;
  group: string;
  question: string;
  answer: string;
  scope: 'draft_only' | 'saved_to_master';
  savedFactId?: string;
  answeredAt: string;
}

export interface RewriteProposal {
  id: string;
  factId: string;
  requirementId?: string;
  style: ProposalStyle;
  rewriteDepth?: RewriteDepth;
  section: string;
  group: string;
  original: string;
  suggested: string;
  reason: string;
  elaboratedPoints?: string[];
  defenseTip?: string;
  reviewerCritique?: string;
  interviewQuestion?: string;
  claims?: ProposalClaim[];
  usedMaterials?: Array<{ id: string; title: string; positioning: string }>;
  promptPackId?: string;
  unresolved?: string[];
  retriedForRisk?: boolean;
  riskFlags: ProposalRiskFlag[];
  status: 'pending' | 'accepted' | 'rejected' | 'edited';
  finalText?: string;
  decidedAt?: string;
}

export interface HeadingEdit {
  name?: string;
  company?: string;
  position?: string;
  institution?: string;
  degree?: string;
  field?: string;
  title?: string;
  startDate?: string;
  endDate?: string | null;
  current?: boolean;
}

/** Which engine produced the draft. Shown to the user, never hidden. */
export type DraftMode = 'model' | 'local';

/** What the draft was written against, frozen when it was generated. */
export interface DraftSnapshot {
  jd?: string;
  jobLink?: string;
  background?: string;
  backgroundStatus?: string;
  backgroundReadAt?: string;
}

export interface Draft {
  id: string;
  company: string;
  jobTitle: string;
  /** True when a disputed title, date or contact field is used provisionally. Never finalised without the user's review. */
  provisional: boolean;
  jobId: string;
  /** The editable JadeAI resume backing this draft. */
  resumeId: string;
  version: number;
  masterRevision: number;
  /** 0 = content first: no page target, nothing is dropped to fit a page count. */
  pages: 0 | 1 | 2;
  mode: DraftMode;
  template: string;
  /** Snapshot of every master paragraph the draft may draw on, as of that revision. */
  facts: Fact[];
  picks: Pick[];
  /** What the user decided on top of the automatic selection, replayed whenever the draft is rebuilt. */
  overrides: Overrides;
  evidence: Evidence[];
  /** Requirements with no evidence, kept inside the tool and never exported. */
  gaps: string[];
  /** Result of rendering the draft: actual page count of the PDF. */
  pageCount: number;
  /** The save counter the client must send back; a mismatch is a conflict, not an overwrite. */
  revision: number;
  /** Job description, company background, link and read time frozen at generation. */
  snapshot?: DraftSnapshot;
  createdAt: string;
  updatedAt: string;
}

/** The user's decisions on top of the automatic selection. */
export interface Overrides {
  /** Paragraphs kept by hand, even if the engine would not have chosen them. */
  pinned?: string[];
  /** Paragraphs taken out; not chosen again when the draft is rebuilt. */
  removed?: string[];
  /** factId → the sentence the user typed instead of the original. */
  edits?: Record<string, string>;
  /** factIds in the order the user arranged them. */
  order?: string[];
  /** factIds whose wording goes back to the original. */
  restore?: string[];
  /** Paragraphs taken out earlier that the user wants back (and kept). */
  unremoved?: string[];
  /**
   * Sentences the user typed themselves in the full editor, with nothing behind
   * them in the master. They carry their own id (`manual-…`) so a rebuild, a
   * retry or a second window can address the same sentence instead of guessing
   * from its position.
   */
  added?: ManualItem[];
  /** Structured heading edits made in the full editor, keyed by header factId. */
  headingEdits?: Record<string, HeadingEdit>;
  /** Human-reviewed AI rewrite proposals attached to this draft. */
  proposals?: RewriteProposal[];
  /** User-confirmed clarification answers gathered during investigation for this draft. */
  clarifications?: DraftClarification[];
  /** Selected section IDs for selective export (empty/undefined means all). */
  exportSections?: string[];
  /** Ledger of enriched / elevated sentences with defense tips and material backing. */
  stretchLedger?: StretchLedgerEntry[];
  /** Pre-populated context from Visual Discovery Workbench when promoted to draft. */
  initialContext?: {
    directionKey?: string;
    promptPackId?: string;
    materialIds?: string[];
    fromDiscoveredJobId?: string;
  };
  /** Holistic AI composition plan snapshot for the A->B->C studio. */
  holisticPlan?: HolisticPlanSnapshot;
  /** Persistent multi-turn Resume Agent conversation & snapshot history. */
  agentSession?: ResumeAgentSession;
  /** User-locked bullets/paragraphs immune to full-resume or Agent overwrites. */
  lockedItems?: LockedResumeItem[];
}

export type AgentExecutionTier =
  | 'tier0_deterministic'
  | 'tier1_direct_stream'
  | 'tier2_bounded_agent'
  | 'tier3_full_react';

export interface InlineEditActionDefinition {
  id: string;
  label: string;
  icon: string;
  description: string;
  instruction: string;
  builtin?: boolean;
}

export interface LockedResumeItem {
  key: string;
  sectionType: 'summary' | 'work_experience' | 'projects' | 'skills';
  groupLabel: string;
  anchorId?: string;
  bulletIndex?: number;
  textSnapshot: string;
  lockedAt: string;
}

export interface QuotedResumeTarget {
  lockKey: string;
  sectionType: 'summary' | 'work_experience' | 'projects' | 'skills';
  sectionId: string;
  sectionTitle: string;
  groupLabel: string;
  anchorId?: string;
  itemIndex?: number;
  bulletIndex?: number;
  text: string;
  bullets?: string[];
}

export interface InlineEditSuggestionItem {
  id: string;
  lockKey: string;
  sectionType: 'summary' | 'work_experience' | 'projects' | 'skills';
  sectionId: string;
  groupLabel: string;
  itemIndex?: number;
  bulletIndex?: number;
  before: string;
  after: string;
  diffSummary: string;
  evidenceUsed: string[];
  riskFlags: string[];
}

export type BuiltinSynthesisScaleId = 'faithful' | 'graft' | 'reconstruct';
export type SynthesisScaleId = BuiltinSynthesisScaleId | (string & {});

export interface SynthesisStrategyDefinition {
  id: SynthesisScaleId;
  name: string;
  shortLabel: string;
  description: string;
  sourceRepo?: string;
  builtin?: boolean;
  /** When true, clean recomposes suppress verbatim original bullets & previous drafts so LLMs reconstruct from scratch. */
  ignoreOriginalBullets?: boolean;
  /** Maximum number of core reference materials recalled for holistic composition. */
  maxRecallMaterials?: number;
  workPolicyPrompt: string;
  projectPolicyPrompt: string;
}

export interface SectionProvenanceMaterialRef {
  id: string;
  title: string;
  positioning: string;
  borrowedPoints: string;
}

export interface SectionProvenanceItem {
  id: string;
  section: '工作经历' | '实习经历' | '项目经历' | '个人简介' | '专业技能';
  heading: string;
  anchorId?: string;
  masterBasis?: string;
  materialRefs: SectionProvenanceMaterialRef[];
  rationale: string;
}

export type AgentIntentCategory =
  | 'qa_provenance'
  | 'library_search'
  | 'jd_diagnosis'
  | 'settings_adjust'
  | 'ambiguous_critique'
  | 'targeted_edit'
  | 'full_recompose';

export type AgentActionPolicy = 'never_mutate' | 'propose_with_confirm_button' | 'direct_mutate';

export type AgentScopeKey = 'summary' | 'skills' | 'work' | 'projects';

export interface AgentDetectedIntent {
  category: AgentIntentCategory;
  policy: AgentActionPolicy;
  label: string;
  targetScopes?: AgentScopeKey[];
  targetIndex?: number;
  matchedSkillId?: string;
  matchedSkillName?: string;
  confidence: 'high' | 'medium';
}

export interface AgentProposedAction {
  label: string;
  promptToExecute: string;
  skillId?: string;
  targetScopes?: AgentScopeKey[];
  targetIndex?: number;
}

export interface AgentSkillDefinition {
  id: string;
  slash: string;
  name: string;
  shortLabel: string;
  icon: string;
  description: string;
  sourceRepo?: string;
  builtin?: boolean;
  enabled?: boolean;
  executionPolicy: 'read_only' | 'mutate_allowed' | 'propose_first';
  targetScopes?: Array<AgentScopeKey | 'all'>;
  triggerKeywords: string[];
  ragQueryBoost?: string;
  systemPrompt: string;
}

export interface RagChunkHit {
  chunkId: string;
  sourceType: 'master_fact' | 'reference_material';
  sourceId: string;
  sourceTitle: string;
  positioning: string;
  headingPath: string;
  content: string;
  score: number;
  retrievalMode: 'bm25' | 'hybrid_rrf';
  rerankScore?: number;
  rerankMode?: 'local_structural' | 'rankllm' | 'cross_encoder';
  expandedNeighborCount?: number;
}

export interface ResumeAgentToolTrace {
  tool:
    | 'inspect_draft_and_provenance'
    | 'search_materials'
    | 'read_material_detail'
    | 'patch_resume'
    | 'rag_search_chunks'
    | 'rag_expand_doc'
    | 'activate_skill'
    | 'update_studio_settings'
    | 'reselect_materials';
  summary: string;
  detail?: string;
  elapsedMs?: number;
}

export interface ResumeAgentSnapshot {
  id: string;
  label: string;
  createdAt: string;
  turnMessageId?: string;
  changedScopes: string[];
  sections: unknown[];
  holisticPlan?: HolisticPlanSnapshot;
}

export type ResumeAgentChatMode = 'auto' | 'qa_only';

export interface AgentImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
}

export interface ResumeAgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  attachments?: AgentImageAttachment[];
  chatMode?: ResumeAgentChatMode;
  mutatedResume?: boolean;
  changedScopes?: string[];
  snapshotId?: string;
  previousSnapshotId?: string;
  detectedIntent?: AgentDetectedIntent;
  executionTier?: AgentExecutionTier;
  quotedTarget?: QuotedResumeTarget;
  inlineSuggestions?: InlineEditSuggestionItem[];
  proposedAction?: AgentProposedAction;
  ragHitsCount?: number;
  settingsChanged?: string[];
  provenanceHighlights?: SectionProvenanceItem[];
  followUpSuggestions?: string[];
  toolTraces?: ResumeAgentToolTrace[];
  thinkingSummary?: string;
  telemetry?: HolisticTelemetrySnapshot;
}

export interface ResumeAgentThread {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ResumeAgentMessage[];
  rollingSummary?: string;
  summarizedMessageCount?: number;
  workingMemory?: string[];
}

export interface ResumeAgentSession {
  synthesisScaleId: SynthesisScaleId;
  promptPackId?: string;
  pinnedMaterialIds: string[];
  activeSnapshotId?: string;
  activeThreadId?: string;
  threads?: ResumeAgentThread[];
  rollingSummary?: string;
  summarizedMessageCount?: number;
  workingMemory?: string[];
  messages: ResumeAgentMessage[];
  snapshots: ResumeAgentSnapshot[];
  updatedAt: string;
}

export type ResumeAgentStreamEvent =
  | {
      type: 'stage';
      stage: 'selecting' | 'reasoning' | 'generating' | 'applying';
      message: string;
      elapsedMs: number;
    }
  | {
      type: 'intent';
      intent: AgentDetectedIntent;
      executionTier?: AgentExecutionTier;
      elapsedMs: number;
    }
  | {
      type: 'tool';
      trace: ResumeAgentToolTrace;
      elapsedMs: number;
    }
  | {
      type: 'delta';
      phase: 'reasoning' | 'generating';
      reasoningDelta?: string;
      textDelta?: string;
      liveReplyMarkdown?: string;
      liveSectionHint: string;
      telemetry: HolisticTelemetrySnapshot;
    };

export interface HolisticMetricCheckItem {
  id: string;
  section: string;
  label: string;
  metricText: string;
  context: string;
  sourceType: 'from_material' | 'ai_suggested';
}

export interface HolisticSelectedMaterialItem {
  id: string;
  title: string;
  positioning: string;
  usageNote: string;
}

import type { HolisticTelemetrySnapshot } from './optimizer/telemetry';

export interface HolisticPlanSnapshot {
  generatedAt: string;
  usedModel: boolean;
  strategySummary: string[];
  selectedMaterials: HolisticSelectedMaterialItem[];
  metricsToVerify: HolisticMetricCheckItem[];
  customInstruction?: string;
  synthesisScaleId?: SynthesisScaleId;
  promptPackId?: string;
  promptPackName?: string;
  provenance?: SectionProvenanceItem[];
  followUpSuggestions?: string[];
  telemetry?: HolisticTelemetrySnapshot;
  thinkingSummary?: string;
}

export type HolisticComposeProgressEvent =
  | {
      type: 'stage';
      stage: 'selecting' | 'reasoning' | 'generating' | 'applying';
      message: string;
      elapsedMs: number;
    }
  | {
      type: 'materials';
      selectedMaterials: HolisticSelectedMaterialItem[];
      telemetry: HolisticTelemetrySnapshot;
    }
  | {
      type: 'delta';
      phase: 'reasoning' | 'generating';
      reasoningDelta?: string;
      textDelta?: string;
      liveSectionHint: string;
      telemetry: HolisticTelemetrySnapshot;
    };

/** One sentence or heading that exists only in this draft. */
export interface ManualItem {
  id: string;
  /** Which section it belongs to, e.g. 工作经历. */
  section: string;
  /** Which entry it belongs to inside that section. */
  group: string;
  text: string;
  /** Defaults to `'bullet'`; set to `'header'` for an entry heading or `'field'` for a contact field. */
  kind?: 'header' | 'bullet' | 'field';
  /** Provenance label shown in source inspection, e.g. `'公司素材新生成经历'`. */
  sourceLabel?: string;
}

export interface FinalRecord {
  id: string;
  draftId: string;
  jobId: string;
  version: number;
  company: string;
  title: string;
  /** Job description as it was when the application was finalised. */
  jd: string;
  /** Resume title and sections exactly as finalised. */
  content: { title: string; template: string; sections: unknown[] };
  sources: { factId: string; text: string; original: string; sources: FactSource[]; requirementIds: string[] }[];
  docxPath: string;
  pdfPath: string;
  pdfFileName?: string;
  stretchCount?: number;
  pageCount: number;
  createdAt: string;
}
