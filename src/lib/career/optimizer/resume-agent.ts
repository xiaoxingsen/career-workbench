import { type LanguageModel } from 'ai';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import {
  applyAgentSectionsAndSession,
  getDraft,
  getJob,
  getMaster,
  saveDraftAgentSessionOnly,
  updateDraftAgentPrefs,
  updateDraftTemplate,
} from '../service';
import { listReferenceMaterials } from '../materials';
import { ALL_TEMPLATES } from '../templates';
import type { ResumeSection } from '../render';
import type {
  AgentDetectedIntent,
  AgentExecutionTier,
  AgentImageAttachment,
  AgentProposedAction,
  AgentScopeKey,
  AgentSkillDefinition,
  Fact,
  HolisticMetricCheckItem,
  HolisticPlanSnapshot,
  HolisticSelectedMaterialItem,
  InlineEditSuggestionItem,
  LockedResumeItem,
  QuotedResumeTarget,
  RagChunkHit,
  ResumeAgentChatMode,
  ResumeAgentMessage,
  ResumeAgentSession,
  ResumeAgentSnapshot,
  ResumeAgentStreamEvent,
  ResumeAgentThread,
  ResumeAgentToolTrace,
  SectionProvenanceItem,
  SynthesisScaleId,
  SynthesisStrategyDefinition,
} from '../types';
import { classifyUserIntent } from './agent-intent';
import { routeAgentExecution } from './agent-router';
import { resolveEnabledAgentSkills } from './agent-skills';
import {
  deriveThreadTitle,
  normalizeAgentSessionThreads,
  upsertThreadInSession,
} from './agent-threads';
import { recordAiTrace } from './ai-trace-log';
import { readMaterialsDeepDetail, searchMaterialsInPool, type MaterialPoolSearchHit } from './context';
import { assembleManagedAgentContext } from './context-manager';
import { runInlineResumeEdit } from './inline-editor';
import {
  buildHolisticWritingStylePrompt,
  findPromptPackByQuery,
  recommendPromptPackKeyForJob,
  resolvePromptPackForDraftJob,
  toEffectivePromptPack,
} from './prompts';
import type { RerankerConfig } from './rag-reranker';
import {
  cleanBulletText,
  extractPartialJsonStringField,
  parseJsonObjectRobust,
  streamModelPromptWithTelemetry,
  stripThinkBlocks,
} from './stream-runner';
import { listAllSynthesisStrategies, resolveSynthesisStrategy } from './synthesis-presets';
import {
  buildTelemetrySnapshot,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from './telemetry';
import {
  expandRagDocumentNeighbors,
  retrieveVaultRagChunks,
  type EmbeddingConfig,
} from './vault-rag';
import {
  isVisionUnsupportedError,
  sanitizeImageAttachments,
} from './vision-support';

export interface RunResumeAgentTurnInput {
  userId: string;
  draftId: string;
  userMessage: string;
  attachments?: AgentImageAttachment[];
  threadId?: string;
  chatMode?: ResumeAgentChatMode;
  skillId?: string;
  confirmProposedAction?: boolean;
  customSkills?: AgentSkillDefinition[];
  disabledSkillIds?: string[];
  embeddingConfig?: EmbeddingConfig;
  rerankerConfig?: RerankerConfig;
  quotedTarget?: QuotedResumeTarget;
  synthesisScaleId?: SynthesisScaleId;
  promptPackId?: string;
  customSynthesisStrategy?: SynthesisStrategyDefinition;
  customSynthesisStrategies?: SynthesisStrategyDefinition[];
  pinnedMaterialIds?: string[];
  expectedRevision?: number;
  allowLocalFallback?: boolean;
  model?: LanguageModel;
  modelMeta?: {
    provider?: string;
    modelId?: string;
    baseURL?: string;
  };
  customPricing?: Partial<CustomModelPricingOverride>;
  signal?: AbortSignal;
  onEvent?: (event: ResumeAgentStreamEvent) => void;
}

export interface RunResumeAgentTurnResult {
  draft: NonNullable<Awaited<ReturnType<typeof getDraft>>>;
  resume: NonNullable<Awaited<ReturnType<typeof resumeRepository.findById>>>;
  message: ResumeAgentMessage;
  mutatedResume: boolean;
}

const MAX_REACT_STEPS = 4;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function cloneSections(sections: unknown[]): ResumeSection[] {
  return JSON.parse(JSON.stringify(sections)) as ResumeSection[];
}

function summarizeLiveResumeForPrompt(sections: ResumeSection[], masterFacts: Fact[]) {
  const summarySec = sections.find((s) => s.type === 'summary');
  const skillsSec = sections.find((s) => s.type === 'skills');
  const workSecs = sections.filter((s) => s.type === 'work_experience');
  const projectSec = sections.find((s) => s.type === 'projects');
  const eduSec = sections.find((s) => s.type === 'education');
  const infoSec = sections.find((s) => s.type === 'personal_info');

  const workItems: Array<{
    globalIndex: number;
    sectionTitle: string;
    anchorId: string;
    company: string;
    position: string;
    startDate: string;
    endDate: string;
    highlights: string[];
  }> = [];

  for (const wSec of workSecs) {
    const rawItems = Array.isArray((wSec.content as Record<string, unknown>)?.items)
      ? ((wSec.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
      : [];
    for (const item of rawItems) {
      workItems.push({
        globalIndex: workItems.length,
        sectionTitle: wSec.title || '工作经历',
        anchorId: String(item.id ?? ''),
        company: String(item.company ?? ''),
        position: String(item.position ?? ''),
        startDate: String(item.startDate ?? ''),
        endDate: item.current ? '至今' : String(item.endDate ?? ''),
        highlights: Array.isArray(item.highlights) ? item.highlights.map(String) : [],
      });
    }
  }

  const projectItemsRaw = Array.isArray((projectSec?.content as Record<string, unknown> | undefined)?.items)
    ? ((projectSec?.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];
  const projects = projectItemsRaw.map((item, idx) => ({
    index: idx,
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    role: String(item.description ?? ''),
    startDate: String(item.startDate ?? ''),
    endDate: String(item.endDate ?? ''),
    highlights: Array.isArray(item.highlights) ? item.highlights.map(String) : [],
  }));

  const eduItems = Array.isArray((eduSec?.content as Record<string, unknown> | undefined)?.items)
    ? ((eduSec?.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];

  const skillsList = Array.isArray((skillsSec?.content as Record<string, unknown> | undefined)?.categories)
    ? ((skillsSec?.content as Record<string, unknown>).categories as Array<Record<string, unknown>>).map((c) => {
        const list = Array.isArray(c.skills) ? c.skills : Array.isArray(c.items) ? c.items : [];
        return `${String(c.name ?? '核心技能')}：${list.map(String).join('、')}`;
      })
    : [];

  return {
    lockedPersonalInfo: {
      fullName: String((infoSec?.content as Record<string, unknown> | undefined)?.fullName ?? ''),
      jobTitle: String((infoSec?.content as Record<string, unknown> | undefined)?.jobTitle ?? ''),
    },
    lockedEducation: eduItems.map((e) => ({
      institution: String(e.institution ?? ''),
      degree: String(e.degree ?? ''),
      field: String(e.field ?? ''),
      startDate: String(e.startDate ?? ''),
      endDate: String(e.endDate ?? ''),
    })),
    summary: String((summarySec?.content as Record<string, unknown> | undefined)?.text ?? ''),
    skills: skillsList,
    workExperiences: workItems,
    projects,
    masterOriginalProjectsCount: masterFacts.filter((f) => f.section === '项目经历' && f.kind === 'header').length,
  };
}

function parseProjectHeaderParts(headerRaw: string): {
  name: string;
  description: string;
  startDate: string;
  endDate: string;
} {
  const parts = headerRaw
    .split(/[｜|]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const name = parts[0] || headerRaw.trim() || '定制项目经历';
  let description = '';
  let periodRaw = '';
  for (const part of parts.slice(1)) {
    if (/\d{4}|至今|近期专项/.test(part)) {
      periodRaw = part;
    } else if (!description) {
      description = part;
    }
  }
  const periodMatch = /(\d{4}(?:[./-]\d{1,2})?)\s*[-–—~～至到]+\s*(\d{4}(?:[./-]\d{1,2})?|至今)/.exec(periodRaw);
  const normDate = (d: string) => d.replace(/[./]/g, '-').replace(/^-|-$/g, '');
  return {
    name,
    description,
    startDate: periodMatch ? normDate(periodMatch[1]) : periodRaw === '近期专项' ? '近期专项' : '',
    endDate: periodMatch ? (periodMatch[2] === '至今' ? '至今' : normDate(periodMatch[2])) : '',
  };
}

function mergeMetrics(
  existing: HolisticMetricCheckItem[],
  incoming: HolisticMetricCheckItem[],
  replacedSections: Set<string>,
): HolisticMetricCheckItem[] {
  const kept = existing.filter((item) => !replacedSections.has(item.section));
  const merged = [...kept];
  const seen = new Set(merged.map((m) => `${m.section}::${m.label}::${m.metricText}`));
  for (const item of incoming) {
    const key = `${item.section}::${item.label}::${item.metricText}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...item, id: `metric-${merged.length + 1}` });
  }
  return merged;
}

function mergeProvenance(
  existing: SectionProvenanceItem[],
  incoming: SectionProvenanceItem[],
): SectionProvenanceItem[] {
  if (incoming.length === 0) return existing;
  const out = [...existing];
  for (const item of incoming) {
    const matchIdx = out.findIndex(
      (old) =>
        old.section === item.section &&
        ((item.anchorId && old.anchorId === item.anchorId) ||
          (item.heading && old.heading.trim() === item.heading.trim())),
    );
    if (matchIdx >= 0) {
      out[matchIdx] = { ...item, id: out[matchIdx].id };
    } else {
      out.push(item);
    }
  }
  return out;
}

function applyAgentPatchToSections(params: {
  liveSections: ResumeSection[];
  patchObj: Record<string, unknown>;
  availableMaterialMap: Map<string, { id: string; title: string; positioning: string }>;
  existingMetrics: HolisticMetricCheckItem[];
  existingProvenance: SectionProvenanceItem[];
  allowedScopes?: AgentScopeKey[];
  lockedItems?: LockedResumeItem[];
}): {
  nextSections: ResumeSection[];
  changedScopes: string[];
  skippedLockedLabels: string[];
  nextMetrics: HolisticMetricCheckItem[];
  nextProvenance: SectionProvenanceItem[];
  usedMaterialsDelta: HolisticSelectedMaterialItem[];
} {
  const nextSections = cloneSections(params.liveSections);
  const changedScopes: string[] = [];
  const skippedLockedLabels: string[] = [];
  const lockedItems = params.lockedItems ?? [];
  const replacedMetricSections = new Set<string>();
  const newMetrics: HolisticMetricCheckItem[] = [];
  const newProvenance: SectionProvenanceItem[] = [];
  const usedMaterialsDelta: HolisticSelectedMaterialItem[] = [];
  const seenDeltaMat = new Set<string>();
  const scopeSet =
    params.allowedScopes && params.allowedScopes.length > 0 ? new Set(params.allowedScopes) : null;
  const isScopeAllowed = (s: AgentScopeKey) => !scopeSet || scopeSet.has(s);

  const registerPlaceholders = (section: string, label: string, placeholders: string[], text: string) => {
    for (const ph of placeholders) {
      newMetrics.push({
        id: `metric-patch-${newMetrics.length + 1}`,
        section,
        label,
        metricText: ph,
        context: text.slice(0, 90),
        sourceType: 'ai_suggested',
      });
    }
  };

  if (Array.isArray(params.patchObj.metricsToVerify)) {
    for (const raw of params.patchObj.metricsToVerify) {
      if (!isRecord(raw)) continue;
      const metricText = String(raw.metricText ?? '').trim();
      if (!metricText) continue;
      newMetrics.push({
        id: `metric-patch-${newMetrics.length + 1}`,
        section: String(raw.section ?? '项目经历').trim() || '项目经历',
        label: String(raw.label ?? '指标核对').trim() || '指标核对',
        metricText: metricText.slice(0, 40),
        context: String(raw.context ?? '建议核对实际数值').trim().slice(0, 140),
        sourceType: raw.sourceType === 'from_material' ? 'from_material' : 'ai_suggested',
      });
    }
  }

  const resolveMaterialRefs = (rawIds: unknown, borrowedText: string) => {
    const ids = Array.isArray(rawIds) ? rawIds.map(String).filter(Boolean) : [];
    return ids
      .map((id) => {
        const hit =
          params.availableMaterialMap.get(id) ??
          Array.from(params.availableMaterialMap.values()).find((m) => m.title.trim() === id.trim());
        if (!hit) return null;
        if (!seenDeltaMat.has(hit.id)) {
          seenDeltaMat.add(hit.id);
          usedMaterialsDelta.push({
            id: hit.id,
            title: hit.title,
            positioning: hit.positioning,
            usageNote: borrowedText || '对话微调阶段检索并融入简历正文',
          });
        }
        return {
          id: hit.id,
          title: hit.title,
          positioning: hit.positioning,
          borrowedPoints: borrowedText || '融合核心场景与设计边界',
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  };

  // 1. Optional Summary Update (NEVER touch personal_info / education, and respect summary lock!)
  if (isScopeAllowed('summary') && typeof params.patchObj.summary === 'string' && params.patchObj.summary.trim()) {
    const lockedSummary = lockedItems.find((l) => l.sectionType === 'summary');
    if (lockedSummary) {
      skippedLockedLabels.push('个人简介（已锁定）');
    } else {
      const cleaned = cleanBulletText(params.patchObj.summary);
      registerPlaceholders('个人简介', '个人简介', cleaned.strippedPlaceholders, cleaned.text);
      const idx = nextSections.findIndex((s) => s.type === 'summary');
      if (idx >= 0) {
        nextSections[idx] = {
          ...nextSections[idx],
          visible: true,
          content: { ...(nextSections[idx].content ?? {}), text: cleaned.text },
        };
      } else {
        const insertAt = Math.max(1, nextSections.findIndex((s) => s.type === 'personal_info') + 1);
        nextSections.splice(insertAt, 0, {
          type: 'summary',
          title: '个人简介',
          visible: true,
          content: { text: cleaned.text },
        });
      }
      replacedMetricSections.add('个人简介');
      changedScopes.push('个人简介');
    }
  }

  // 2. Optional Skills Update
  if (isScopeAllowed('skills') && Array.isArray(params.patchObj.skills) && params.patchObj.skills.length > 0) {
    const categories = params.patchObj.skills
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((line, sIdx) => {
        const cleanedLine = cleanBulletText(line).text;
        const [name, ...rest] = cleanedLine.split(/[：:]/);
        const hasColon = rest.length > 0;
        const skillsSrc = hasColon ? rest.join('：') : name;
        return {
          id: `skill-agent-${sIdx}`,
          name: hasColon ? name.trim() : '核心技能',
          skills: skillsSrc
            .split(/[、，,]/)
            .map((x) => x.trim())
            .filter(Boolean),
        };
      })
      .filter((c) => c.skills.length > 0);
    if (categories.length > 0) {
      const idx = nextSections.findIndex((s) => s.type === 'skills');
      if (idx >= 0) {
        nextSections[idx] = {
          ...nextSections[idx],
          visible: true,
          content: { categories },
        };
      } else {
        nextSections.splice(Math.min(2, nextSections.length), 0, {
          type: 'skills',
          title: '专业技能',
          visible: true,
          content: { categories },
        });
      }
      changedScopes.push('专业技能');
    }
  }

  // 3. Optional Work Experience Updates (HARD-ANCHOR LOCKED: only updates highlights!)
  if (isScopeAllowed('work') && Array.isArray(params.patchObj.workUpdates) && params.patchObj.workUpdates.length > 0) {
    const flatWorkRefs: Array<{
      secIdx: number;
      itemIdx: number;
      secTitle: string;
      item: Record<string, unknown>;
    }> = [];
    nextSections.forEach((sec, secIdx) => {
      if (sec.type !== 'work_experience') return;
      const items = Array.isArray((sec.content as Record<string, unknown>)?.items)
        ? ((sec.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
        : [];
      items.forEach((item, itemIdx) => {
        flatWorkRefs.push({ secIdx, itemIdx, secTitle: sec.title || '工作经历', item });
      });
    });

    for (const rawUpdate of params.patchObj.workUpdates) {
      if (!isRecord(rawUpdate)) continue;
      const rawBullets = Array.isArray(rawUpdate.bullets)
        ? rawUpdate.bullets.filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
        : [];
      if (rawBullets.length === 0) continue;

      const anchorId = typeof rawUpdate.anchorId === 'string' ? rawUpdate.anchorId.trim() : '';
      const companyHint = typeof rawUpdate.company === 'string' ? rawUpdate.company.trim() : '';
      const targetIndex = typeof rawUpdate.targetIndex === 'number' ? rawUpdate.targetIndex : -1;

      const matched =
        (anchorId ? flatWorkRefs.find((r) => String(r.item.id ?? '') === anchorId) : undefined) ??
        (companyHint
          ? flatWorkRefs.find(
              (r) =>
                String(r.item.company ?? '').includes(companyHint) ||
                companyHint.includes(String(r.item.company ?? '').trim() || '\u0000'),
            )
          : undefined) ??
        (targetIndex >= 0 && targetIndex < flatWorkRefs.length ? flatWorkRefs[targetIndex] : undefined);

      if (!matched) continue;

      const labelName = String(matched.item.company ?? matched.item.position ?? '工作经历').trim() || '工作经历';
      const cleanedBullets = rawBullets
        .map((b) => {
          const res = cleanBulletText(b);
          registerPlaceholders('工作经历', labelName, res.strippedPlaceholders, res.text);
          return res.text;
        })
        .filter(Boolean);

      if (cleanedBullets.length === 0) continue;

      const targetSec = nextSections[matched.secIdx];
      const secItems = ((targetSec.content as Record<string, unknown>).items as Array<Record<string, unknown>>).slice();
      const existingItem = secItems[matched.itemIdx];
      const existingBullets = Array.isArray(existingItem?.highlights)
        ? (existingItem.highlights as unknown[]).map(String)
        : [];
      const locksForWork = lockedItems.filter(
        (l) =>
          l.sectionType === 'work_experience' &&
          (l.anchorId === String(existingItem?.id ?? '') ||
            l.groupLabel === labelName ||
            (labelName && l.groupLabel.includes(labelName))),
      );

      let finalWorkBullets = [...cleanedBullets];
      if (locksForWork.length > 0) {
        let protectedCount = 0;
        for (const lock of locksForWork) {
          if (lock.bulletIndex !== undefined && lock.bulletIndex >= 0) {
            const lockedText = existingBullets[lock.bulletIndex] || lock.textSnapshot;
            if (lock.bulletIndex < finalWorkBullets.length) {
              finalWorkBullets[lock.bulletIndex] = lockedText;
            } else {
              finalWorkBullets.push(lockedText);
            }
            protectedCount += 1;
          } else {
            finalWorkBullets = [...existingBullets];
            protectedCount = existingBullets.length;
            break;
          }
        }
        if (protectedCount > 0) {
          skippedLockedLabels.push(`${labelName}（保留 ${protectedCount} 条锁定要点）`);
        }
      }

      // Hard-anchor lock: keep company, position, startDate, endDate, current, location strictly unchanged!
      secItems[matched.itemIdx] = {
        ...existingItem,
        highlights: finalWorkBullets,
      };
      nextSections[matched.secIdx] = {
        ...targetSec,
        content: {
          ...targetSec.content,
          items: secItems,
        },
      };

      const provObj = isRecord(rawUpdate.provenance) ? rawUpdate.provenance : null;
      const borrowedSummary = String(provObj?.borrowedSummary ?? provObj?.borrowedPoints ?? '').trim();
      const matRefs = resolveMaterialRefs(
        provObj?.materialIds ?? rawUpdate.materialIds,
        borrowedSummary,
      );
      if (provObj || matRefs.length > 0) {
        newProvenance.push({
          id: `prov-work-${matched.item.id ?? matched.itemIdx}`,
          section: matched.secTitle === '实习经历' ? '实习经历' : '工作经历',
          heading: labelName,
          anchorId: String(matched.item.id ?? ''),
          masterBasis: String(provObj?.masterBasis ?? '锁定原在职公司与时间硬锚点'),
          materialRefs: matRefs,
          rationale: String(provObj?.rationale ?? '按对话指令跨库嫁接补充职责要点'),
        });
      }

      replacedMetricSections.add('工作经历');
      changedScopes.push(`${matched.secTitle}·${labelName}`);
    }
  }

  // 4. Optional Project Updates (partial index, replace_all, append, or remove_index)
  if (isScopeAllowed('projects') && isRecord(params.patchObj.projectUpdates)) {
    const pUpd = params.patchObj.projectUpdates;
    const mode = String(pUpd.mode ?? 'replace_all') as
      | 'replace_all'
      | 'replace_index'
      | 'append'
      | 'remove_index';
    const projSecIdx = nextSections.findIndex((s) => s.type === 'projects');
    const existingItems =
      projSecIdx >= 0 && Array.isArray((nextSections[projSecIdx].content as Record<string, unknown>)?.items)
        ? ((nextSections[projSecIdx].content as Record<string, unknown>).items as Array<Record<string, unknown>>).slice()
        : [];

    const incomingItemsRaw = Array.isArray(pUpd.items) ? pUpd.items : [];
    const builtIncoming = incomingItemsRaw
      .filter((x): x is Record<string, unknown> => isRecord(x))
      .map((rawProj, pIdx) => {
        const header = cleanBulletText(String(rawProj.header ?? '')).text.trim();
        const parts = parseProjectHeaderParts(header);
        const bulletsRaw = Array.isArray(rawProj.bullets)
          ? rawProj.bullets.filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
          : [];
        const highlights = bulletsRaw
          .map((b) => {
            const res = cleanBulletText(b);
            registerPlaceholders('项目经历', parts.name, res.strippedPlaceholders, res.text);
            return res.text;
          })
          .filter(Boolean);

        const provObj = isRecord(rawProj.provenance) ? rawProj.provenance : null;
        const borrowedSummary = String(provObj?.borrowedSummary ?? provObj?.borrowedPoints ?? '').trim();
        const matRefs = resolveMaterialRefs(
          provObj?.materialIds ?? rawProj.materialIds,
          borrowedSummary,
        );
        if (parts.name && (provObj || matRefs.length > 0)) {
          newProvenance.push({
            id: `prov-proj-${crypto.randomUUID().slice(0, 6)}`,
            section: '项目经历',
            heading: parts.name,
            masterBasis: String(provObj?.masterBasis ?? '跨库融合项目经历'),
            materialRefs: matRefs,
            rationale: String(provObj?.rationale ?? '围绕目标岗位需求定向重构'),
          });
        }

        const itemId = `agent-proj-${crypto.randomUUID().slice(0, 8)}-${pIdx}`;
        return {
          id: itemId,
          name: parts.name,
          url: '',
          startDate: parts.startDate,
          endDate: parts.endDate,
          description: parts.description,
          technologies: [] as string[],
          highlights,
        };
      })
      .filter((item) => item.name && item.highlights.length > 0);

    let nextItems = existingItems.slice();
    const targetIdx = typeof pUpd.targetIndex === 'number' ? Math.trunc(pUpd.targetIndex) : -1;

    if (mode === 'replace_all' && builtIncoming.length > 0) {
      nextItems = builtIncoming;
      replacedMetricSections.add('项目经历');
      changedScopes.push('项目经历（全部）');
    } else if (mode === 'replace_index' && builtIncoming.length > 0) {
      if (targetIdx >= 0 && targetIdx < nextItems.length) {
        const preservedId = String(nextItems[targetIdx].id ?? '').trim();
        nextItems.splice(
          targetIdx,
          1,
          ...builtIncoming.map((item, idx) =>
            idx === 0 && preservedId ? { ...item, id: preservedId } : item,
          ),
        );
        changedScopes.push(`项目经历 #${targetIdx + 1}`);
      } else {
        nextItems.push(...builtIncoming);
        changedScopes.push('项目经历（新增）');
      }
    } else if (mode === 'append' && builtIncoming.length > 0) {
      nextItems.push(...builtIncoming);
      changedScopes.push(`项目经历（新增 ${builtIncoming.length} 段）`);
    } else if (mode === 'remove_index' && targetIdx >= 0 && targetIdx < nextItems.length) {
      const removedName = String(nextItems[targetIdx].name ?? `#${targetIdx + 1}`);
      nextItems.splice(targetIdx, 1);
      changedScopes.push(`移除项目「${removedName}」`);
    }

    // Re-enforce project bullet/item locks so replace_all/replace_index/remove_index cannot clobber locked entries
    const projectLocks = lockedItems.filter((l) => l.sectionType === 'projects');
    if (projectLocks.length > 0) {
      const locksByGroup = new Map<string, LockedResumeItem[]>();
      for (const lock of projectLocks) {
        const list = locksByGroup.get(lock.groupLabel) ?? [];
        list.push(lock);
        locksByGroup.set(lock.groupLabel, list);
      }
      for (const [grpLabel, grpLocks] of locksByGroup.entries()) {
        const prefix = grpLabel.split(/[·｜|]/)[0]?.trim() || grpLabel;
        let matchProjIdx = nextItems.findIndex(
          (item) =>
            grpLocks.some((l) => l.anchorId && String(item.id ?? '') === l.anchorId) ||
            String(item.name ?? '') === grpLabel ||
            (prefix && String(item.name ?? '').includes(prefix)),
        );
        if (matchProjIdx < 0) {
          const origItem = existingItems.find(
            (item) =>
              grpLocks.some((l) => l.anchorId && String(item.id ?? '') === l.anchorId) ||
              String(item.name ?? '') === grpLabel ||
              (prefix && String(item.name ?? '').includes(prefix)),
          );
          if (origItem) {
            nextItems.push({ ...origItem });
            matchProjIdx = nextItems.length - 1;
          } else {
            nextItems.push({
              id: `agent-proj-locked-${crypto.randomUUID().slice(0, 6)}`,
              name: prefix || '已锁定项目',
              url: '',
              startDate: '',
              endDate: '',
              description: '',
              technologies: [] as string[],
              highlights: [],
            });
            matchProjIdx = nextItems.length - 1;
          }
        }
        const targetItem = { ...nextItems[matchProjIdx] };
        const bullets = Array.isArray(targetItem.highlights)
          ? (targetItem.highlights as unknown[]).map(String)
          : [];
        for (const lock of grpLocks) {
          if (lock.bulletIndex !== undefined && lock.bulletIndex >= 0 && lock.bulletIndex < bullets.length) {
            bullets[lock.bulletIndex] = lock.textSnapshot;
          } else if (!bullets.includes(lock.textSnapshot)) {
            bullets.push(lock.textSnapshot);
          }
        }
        targetItem.highlights = bullets;
        nextItems[matchProjIdx] = targetItem;
        skippedLockedLabels.push(`${prefix || '项目经历'}（保留 ${grpLocks.length} 条锁定）`);
      }
    }

    if (projSecIdx >= 0) {
      nextSections[projSecIdx] = {
        ...nextSections[projSecIdx],
        visible: nextItems.length > 0,
        content: {
          ...nextSections[projSecIdx].content,
          items: nextItems,
        },
      };
    } else if (nextItems.length > 0) {
      const eduIdx = nextSections.findIndex((s) => s.type === 'education');
      const insertAt = eduIdx >= 0 ? eduIdx : nextSections.length;
      nextSections.splice(insertAt, 0, {
        type: 'projects',
        title: '项目经历',
        visible: true,
        content: { items: nextItems },
      });
    }
  }

  return {
    nextSections,
    changedScopes: Array.from(new Set(changedScopes)),
    skippedLockedLabels: Array.from(new Set(skippedLockedLabels)),
    nextMetrics: mergeMetrics(params.existingMetrics, newMetrics, replacedMetricSections),
    nextProvenance: mergeProvenance(params.existingProvenance, newProvenance),
    usedMaterialsDelta,
  };
}

function buildOfflineFallbackReply(input: {
  userMessage: string;
  jobTitle: string;
  jobCompany: string;
  provenance: SectionProvenanceItem[];
  selectedMaterials: HolisticSelectedMaterialItem[];
  hits: MaterialPoolSearchHit[];
}): { replyMarkdown: string; followUpSuggestions: string[] } {
  const lines: string[] = [
    `当前尚未配置在线 AI 模型密钥，已基于本地溯源账本与全库检索为「${input.jobCompany} · ${input.jobTitle}」整理如下回答：`,
  ];

  if (input.provenance.length > 0) {
    lines.push('', '**当前各段落素材溯源配方：**');
    for (const p of input.provenance.slice(0, 6)) {
      const matNames =
        p.materialRefs.length > 0
          ? p.materialRefs.map((m) => `《${m.title}》（${m.borrowedPoints}）`).join('；')
          : '主要基于母简历底稿';
      lines.push(`- **${p.section} · ${p.heading}**：引用 ${matNames}。理由：${p.rationale}`);
    }
  } else if (input.selectedMaterials.length > 0) {
    lines.push('', '**本版已选用素材：**');
    for (const m of input.selectedMaterials.slice(0, 6)) {
      lines.push(`- **${m.title}**：${m.usageNote}`);
    }
  }

  if (input.hits.length > 0) {
    lines.push('', '**结合你的追问，全库最相关的候选素材：**');
    for (const h of input.hits.slice(0, 5)) {
      lines.push(
        `- **${h.material.title}**（匹配度 ${h.score}，定位：${h.material.positioning}）：${h.previewExcerpt.slice(0, 110)}…`,
      );
    }
  }

  lines.push('', '> 如需让 Agent 深度理解追问并智能改写指定段落，请在右上角「设置」中配置模型 API Key（本次追问未改动右侧简历）。');

  return {
    replyMarkdown: lines.join('\n'),
    followUpSuggestions: [
      '说明每段经历分别是怎么拼接的',
      '查看素材库中还能补充的业务方案切片',
    ],
  };
}

function accumulateTelemetry(
  list: HolisticTelemetrySnapshot[],
  fallback?: HolisticTelemetrySnapshot,
): HolisticTelemetrySnapshot | undefined {
  if (list.length === 0) return fallback;
  if (list.length === 1) return list[0];
  const last = list[list.length - 1];
  const inputTokens = list.reduce((sum, t) => sum + (t.inputTokens || 0), 0);
  const cacheHitTokens = list.reduce((sum, t) => sum + (t.cacheHitTokens || 0), 0);
  const outputTokens = list.reduce((sum, t) => sum + (t.outputTokens || 0), 0);
  const reasoningTokens = list.reduce((sum, t) => sum + (t.reasoningTokens || 0), 0);
  const durationMs = list.reduce((sum, t) => sum + (t.durationMs || 0), 0);
  const estimatedCostCny = list.reduce((sum, t) => sum + (t.estimatedCostCny || 0), 0);
  const cacheHitRate = inputTokens > 0 ? Number(Math.min(1, cacheHitTokens / inputTokens).toFixed(4)) : 0;
  return {
    ...last,
    inputTokens,
    cacheHitTokens,
    cacheHitRate,
    outputTokens,
    reasoningTokens,
    durationMs,
    ttftMs: list[0]?.ttftMs,
    estimatedCostCny: Number(estimatedCostCny.toFixed(6)),
    isExactUsage: list.every((t) => t.isExactUsage),
    tokensPerSecond: durationMs > 0 ? Number(((outputTokens * 1000) / durationMs).toFixed(1)) : last.tokensPerSecond,
  };
}

/**
 * Multi-turn Resume Customization Agent supporting:
 * - Autonomous material pool search & deep `.md` reading tools
 * - Strict separation of Read-Only Q&A / provenance explanation vs targeted partial patching
 * - Automatic pre/post snapshots for 1-click rollback
 * - Full persistence in `career_drafts.overrides.agentSession`
 */
export async function runResumeAgentTurn(
  input: RunResumeAgentTurnInput,
): Promise<RunResumeAgentTurnResult> {
  const cleanAttachments = sanitizeImageAttachments(input.attachments);
  const rawMessageText = input.userMessage.trim();
  if (!rawMessageText && cleanAttachments.length === 0) {
    throw Object.assign(new Error('请输入你想追问或微调的内容'), { status: 400 });
  }
  const userMessageText =
    rawMessageText || '请结合我发送的图片内容帮我分析并给出建议';

  let currentDraft = await getDraft(input.userId, input.draftId);
  if (!currentDraft) throw Object.assign(new Error('稿件不存在'), { status: 404 });
  let baseDraftRevision = currentDraft.revision;

  const [job, master, liveResumeRaw] = await Promise.all([
    getJob(input.userId, currentDraft.jobId),
    getMaster(input.userId),
    resumeRepository.findById(currentDraft.resumeId),
  ]);
  if (!job) throw Object.assign(new Error('岗位不存在'), { status: 404 });
  if (!liveResumeRaw) throw Object.assign(new Error('对应简历不存在'), { status: 404 });
  let liveResume = liveResumeRaw;

  const startedAt = Date.now();
  const emit = (event: ResumeAgentStreamEvent) => {
    if (event.type === 'tool') {
      recordAiTrace({
        category: 'agent',
        event: 'agent.tool',
        status: 'ok',
        durationMs: event.trace.elapsedMs,
        summary: event.trace.summary,
        detail: {
          tool: event.trace.tool,
          ...(event.trace.detail ? { detail: event.trace.detail } : {}),
        },
      });
    }
    try {
      input.onEvent?.(event);
    } catch {
      // UI listener failure must never break agent turn
    }
  };

  const chatMode: ResumeAgentChatMode = input.chatMode === 'qa_only' ? 'qa_only' : 'auto';
  const prevSession = currentDraft.overrides.agentSession;
  const allCustomStrategies = [
    ...(input.customSynthesisStrategies ?? []),
    ...(input.customSynthesisStrategy ? [input.customSynthesisStrategy] : []),
  ];
  const allStrategies = listAllSynthesisStrategies(allCustomStrategies);
  let activeStrategy = resolveSynthesisStrategy(
    input.synthesisScaleId ?? prevSession?.synthesisScaleId ?? currentDraft.overrides.holisticPlan?.synthesisScaleId,
    allCustomStrategies,
  );
  let activePromptPackPref =
    input.promptPackId ??
    prevSession?.promptPackId ??
    currentDraft.overrides.initialContext?.promptPackId ??
    'auto';
  const initialPackRes = await resolvePromptPackForDraftJob(
    input.userId,
    job,
    activePromptPackPref,
  );
  const allPromptPacks = initialPackRes.allPacks;
  let activePack = initialPackRes.pack;
  let activePackAuto = initialPackRes.autoMatched;
  let promptPackChanged = false;
  let pinnedMaterialIds = [...(input.pinnedMaterialIds ?? prevSession?.pinnedMaterialIds ?? [])];

  const liveSections = cloneSections((liveResume.sections ?? []) as unknown[]);
  const masterFacts = (master?.facts as Fact[] | undefined) ?? currentDraft.facts;
  const existingPlan = currentDraft.overrides.holisticPlan;
  const existingProvenance = existingPlan?.provenance ?? [];
  const existingSelectedMaterials = existingPlan?.selectedMaterials ?? [];

  const enabledSkills = resolveEnabledAgentSkills(input.customSkills, input.disabledSkillIds);
  const normalizedThreads = normalizeAgentSessionThreads(prevSession);
  const requestedThreadId = input.threadId?.trim();
  const targetThread =
    (requestedThreadId
      ? normalizedThreads.threads.find((t) => t.id === requestedThreadId)
      : undefined) ??
    (!requestedThreadId ? normalizedThreads.activeThread : null);
  const activeThreadId = targetThread?.id || requestedThreadId || `thread-${crypto.randomUUID().slice(0, 8)}`;
  const prevMessages = targetThread?.messages ?? [];
  const prevRollingSummary = targetThread?.rollingSummary;
  const prevSummarizedCount = targetThread?.summarizedMessageCount;
  const prevWorkingMemory = targetThread?.workingMemory;
  const lastAssistantMessage = [...prevMessages].reverse().find((m) => m.role === 'assistant');
  const detectedIntent = classifyUserIntent({
    userMessage: userMessageText,
    chatMode,
    explicitSkillId: input.skillId,
    confirmProposedAction: input.confirmProposedAction,
    lastAssistantMessage,
    activeSkills: enabledSkills,
  });
  const activeSkill = detectedIntent.matchedSkillId
    ? enabledSkills.find((s) => s.id === detectedIntent.matchedSkillId)
    : undefined;
  const lockedItems = currentDraft.overrides.lockedItems ?? [];

  const route = routeAgentExecution({
    userMessage: userMessageText,
    detectedIntent,
    activeSkill,
    attachments: cleanAttachments,
    quotedTarget: input.quotedTarget,
    allStrategies,
    allPromptPacks,
    activeScaleId: activeStrategy.id,
    activePromptPackId: activePromptPackPref,
    pinnedMaterialIds,
    currentTemplateId: currentDraft.template,
    jobTitle: job.title,
    jobJd: job.jd ?? '',
  });
  const executionTier: AgentExecutionTier = route.tier;

  recordAiTrace({
    category: 'agent',
    event: 'agent.turn.start',
    status: 'start',
    provider: input.modelMeta?.provider,
    model: input.modelMeta?.modelId,
    baseURL: input.modelMeta?.baseURL,
    summary: `Agent 轮次开始：${detectedIntent.label}（${executionTier} · maxSteps=${route.maxSteps}）`,
    detail: {
      draftId: input.draftId,
      executionTier,
      maxSteps: route.maxSteps,
      skipVaultRag: route.skipVaultRag,
      intent: detectedIntent.category,
      policy: detectedIntent.policy,
      skillId: activeSkill?.id ?? null,
      scaleId: activeStrategy.id,
      embeddingEnabled: Boolean(input.embeddingConfig?.enabled),
      rerankMode: input.rerankerConfig?.mode ?? 'local_structural',
      messagePreview: userMessageText.slice(0, 80),
    },
  });

  const recordTurnDone = (opts: {
    mutatedResume: boolean;
    changedScopes?: string[];
    settingsChanged?: string[];
    ragHitsCount?: number;
    fallback?: boolean;
  }) => {
    recordAiTrace({
      category: 'agent',
      event: 'agent.turn.done',
      status: opts.fallback ? 'fallback' : 'ok',
      provider: input.modelMeta?.provider,
      model: input.modelMeta?.modelId,
      baseURL: input.modelMeta?.baseURL,
      durationMs: Date.now() - startedAt,
      summary: opts.mutatedResume
        ? `Agent 轮次完成：更新 ${(opts.changedScopes ?? ['简历']).join('、')}`
        : 'Agent 轮次完成（仅回复未改稿）',
      detail: {
        draftId: input.draftId,
        mutatedResume: opts.mutatedResume,
        changedScopes: opts.changedScopes ?? [],
        settingsChanged: opts.settingsChanged ?? [],
        ragHitsCount: opts.ragHitsCount ?? 0,
      },
    });
  };

  emit({
    type: 'intent',
    intent: detectedIntent,
    executionTier,
    elapsedMs: Date.now() - startedAt,
  });

  const nowIso = new Date().toISOString();
  const userMsg: ResumeAgentMessage = {
    id: `msg-${crypto.randomUUID().slice(0, 8)}`,
    role: 'user',
    content: userMessageText,
    createdAt: nowIso,
    ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
    ...(input.quotedTarget ? { quotedTarget: input.quotedTarget } : {}),
    chatMode,
  };

  const buildUpdatedSession = (opts: {
    messages: ResumeAgentMessage[];
    rollingSummary?: string;
    summarizedMessageCount?: number;
    workingMemory?: string[];
    activeSnapshotId?: string;
    snapshots?: ResumeAgentSnapshot[];
    updatedAt: string;
  }): ResumeAgentSession => {
    const baseSession: ResumeAgentSession = {
      synthesisScaleId: activeStrategy.id,
      promptPackId: activePromptPackPref,
      pinnedMaterialIds,
      ...(opts.activeSnapshotId ? { activeSnapshotId: opts.activeSnapshotId } : {}),
      ...(normalizedThreads.threads.length > 0 ? { threads: normalizedThreads.threads } : {}),
      activeThreadId,
      messages: opts.messages,
      snapshots: opts.snapshots ?? prevSession?.snapshots ?? [],
      updatedAt: opts.updatedAt,
    };
    const nextTitle =
      targetThread && targetThread.messages.length > 0
        ? targetThread.title
        : deriveThreadTitle(opts.messages, targetThread?.title || '主对话');
    const updatedThread: ResumeAgentThread = {
      id: activeThreadId,
      title: nextTitle,
      createdAt: targetThread?.createdAt ?? nowIso,
      updatedAt: opts.updatedAt,
      messages: opts.messages,
      ...(opts.rollingSummary ? { rollingSummary: opts.rollingSummary } : {}),
      ...(typeof opts.summarizedMessageCount === 'number'
        ? { summarizedMessageCount: opts.summarizedMessageCount }
        : {}),
      ...(opts.workingMemory ? { workingMemory: opts.workingMemory } : {}),
    };
    return upsertThreadInSession(baseSession, updatedThread);
  };

  // Tier 0: Deterministic Local Execution (0 LLM calls, <50ms)
  if (executionTier === 'tier0_deterministic' && route.deterministicAction) {
    if (route.deterministicAction.kind === 'help_comparison') {
      const assistantMsg: ResumeAgentMessage = {
        id: `msg-${crypto.randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: route.deterministicAction.markdown,
        createdAt: new Date().toISOString(),
        chatMode,
        mutatedResume: false,
        detectedIntent,
        executionTier: 'tier0_deterministic',
        toolTraces: [
          {
            tool: 'inspect_draft_and_provenance',
            summary: 'Tier 0 本地预设直答（0 次模型调用）',
            elapsedMs: Date.now() - startedAt,
          },
        ],
      };
      const nextSession = buildUpdatedSession({
        activeSnapshotId: prevSession?.activeSnapshotId,
        rollingSummary: prevRollingSummary,
        summarizedMessageCount: prevSummarizedCount,
        workingMemory: prevWorkingMemory,
        messages: [...prevMessages, userMsg, assistantMsg],
        snapshots: prevSession?.snapshots ?? [],
        updatedAt: assistantMsg.createdAt,
      });
      const savedDraft = await saveDraftAgentSessionOnly(input.userId, currentDraft.id, nextSession);
      recordTurnDone({ mutatedResume: false, ragHitsCount: 0 });
      return {
        draft: savedDraft,
        resume: { ...liveResume, revision: savedDraft.revision },
        message: assistantMsg,
        mutatedResume: false,
      };
    }

    const act = route.deterministicAction;
    const settingsChangedLocal: string[] = [];
    let tplUpdated = false;
    if (act.scaleId) {
      const foundScale = allStrategies.find((s) => s.id === act.scaleId);
      if (foundScale) {
        activeStrategy = foundScale;
        settingsChangedLocal.push(`拼接尺度 → ${foundScale.name.replace('（推荐）', '')}`);
      }
    }
    if (act.promptPackId) {
      if (act.promptPackId === 'auto') {
        activePromptPackPref = 'auto';
        const rec = recommendPromptPackKeyForJob(job);
        const recView = allPromptPacks.find((p) => p.key === rec.packKey);
        if (recView) {
          activePack = toEffectivePromptPack(recView);
          promptPackChanged = true;
        }
        settingsChangedLocal.push(`PM 文风 → 自动按JD(${activePack.name})`);
      } else {
        const foundPack = allPromptPacks.find((p) => p.key === act.promptPackId);
        if (foundPack) {
          activePromptPackPref = foundPack.key;
          activePack = toEffectivePromptPack(foundPack);
          promptPackChanged = true;
          settingsChangedLocal.push(`PM 文风 → ${foundPack.name}`);
        }
      }
    }
    if (act.clearPinnedMaterials) {
      pinnedMaterialIds = [];
      settingsChangedLocal.push('已清空必用素材锁定');
    }
    if (act.templateId && act.templateId !== currentDraft.template) {
      const switched = await updateDraftTemplate(input.userId, currentDraft.id, act.templateId, baseDraftRevision);
      if (switched) {
        currentDraft = switched;
        tplUpdated = true;
        settingsChangedLocal.push(`简历模板 → ${act.templateLabel ?? act.templateId}`);
      }
    }
    if (act.scaleId || act.promptPackId || act.clearPinnedMaterials) {
      await updateDraftAgentPrefs(input.userId, currentDraft.id, {
        synthesisScaleId: activeStrategy.id,
        promptPackId: activePromptPackPref,
        pinnedMaterialIds,
      });
    }
    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: `⚡ 已即时完成工作台设置调整：\n${settingsChangedLocal.map((c) => `- **${c}**`).join('\n')}${tplUpdated ? '\n\n右侧预览已实时刷新。' : '\n\n若需按新尺度/文风重新改写整份简历，可点击下方按钮。'}`,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      detectedIntent,
      executionTier: 'tier0_deterministic',
      settingsChanged: settingsChangedLocal,
      ...(!tplUpdated
        ? {
            proposedAction: {
              label: '✨ 按新设置重写简历',
              promptToExecute: '请按刚更新的尺度、文风与素材配置重排整份简历',
            },
          }
        : {}),
      toolTraces: [
        {
          tool: 'update_studio_settings',
          summary: `Tier 0 本地秒切：${settingsChangedLocal.join(' · ')}`,
          elapsedMs: Date.now() - startedAt,
        },
      ],
    };
    const nextSession = buildUpdatedSession({
      activeSnapshotId: prevSession?.activeSnapshotId,
      rollingSummary: prevRollingSummary,
      summarizedMessageCount: prevSummarizedCount,
      workingMemory: prevWorkingMemory,
      messages: [...prevMessages, userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    });
    const savedDraft = await saveDraftAgentSessionOnly(
      input.userId,
      currentDraft.id,
      nextSession,
      {
        synthesisScaleId: activeStrategy.id,
        ...(promptPackChanged ? { promptPackId: activePack.key, promptPackName: activePack.name } : {}),
      },
    );
    if (tplUpdated) {
      liveResume = (await resumeRepository.findById(currentDraft.resumeId)) ?? liveResume;
    }
    recordTurnDone({ mutatedResume: false, settingsChanged: settingsChangedLocal, ragHitsCount: 0 });
    return {
      draft: savedDraft,
      resume: { ...liveResume, revision: savedDraft.revision },
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  // Tier 1A: Quoted side-pane micro-edit (1 model call, skips vault RAG, returns per-item Before/After suggestions!)
  if (input.quotedTarget) {
    emit({
      type: 'stage',
      stage: 'generating',
      message: `正在按「${input.quotedTarget.groupLabel}」已有证据单轮微调引用内容…`,
      elapsedMs: Date.now() - startedAt,
    });
    const inlineRes = await runInlineResumeEdit({
      userId: input.userId,
      draftId: input.draftId,
      target: input.quotedTarget,
      actionId: 'quote_custom',
      customAction: {
        id: 'quote_custom',
        label: '对话引用微调',
        icon: '💬',
        description: userMessageText,
        instruction: userMessageText,
      },
      promptPackId: activePromptPackPref,
      model: input.model,
      modelMeta: input.modelMeta,
      customPricing: input.customPricing,
      allowLocalFallback: input.allowLocalFallback || !input.model,
      signal: input.signal,
    });
    const inlineSuggestions: InlineEditSuggestionItem[] = inlineRes.items;
    const summaryText =
      inlineSuggestions.length > 0
        ? [
            `🚀 已针对引用的 **「${input.quotedTarget.groupLabel}」** 生成 **${inlineSuggestions.length} 条**对比微调建议（只读该段与绑定证据，1 轮完成）：`,
            '',
            ...inlineSuggestions.map(
              (sug, idx) =>
                `${idx + 1}. **${sug.diffSummary}**\n   - 改后参考：${sug.after}`,
            ),
            '',
            '你可以在下方逐条点击 **✓ 采用** 或 **✓ 采用并锁定 🔒**，未确认前绝不覆盖原文。',
          ].join('\n')
        : '暂未生成可替代的微调版本，请补充具体的改写要求。';

    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: summaryText,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      detectedIntent,
      executionTier: 'tier1_direct_stream',
      inlineSuggestions,
      toolTraces: [
        {
          tool: 'inspect_draft_and_provenance',
          summary: `引用直改（1 轮 · 0 全库 RAG）：${inlineRes.usedEvidenceTitles.join('、') || '原句与母稿'}`,
          elapsedMs: Date.now() - startedAt,
        },
      ],
      ...(inlineRes.telemetry ? { telemetry: inlineRes.telemetry } : {}),
    };
    const nextSession = buildUpdatedSession({
      activeSnapshotId: prevSession?.activeSnapshotId,
      rollingSummary: prevRollingSummary,
      summarizedMessageCount: prevSummarizedCount,
      workingMemory: prevWorkingMemory,
      messages: [...prevMessages, userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    });
    const savedDraft = await saveDraftAgentSessionOnly(input.userId, currentDraft.id, nextSession);
    recordTurnDone({ mutatedResume: false, ragHitsCount: 0 });
    return {
      draft: savedDraft,
      resume: { ...liveResume, revision: savedDraft.revision },
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  emit({
    type: 'stage',
    stage: 'selecting',
    message: route.skipVaultRag
      ? '已命中 1 轮直连快速通道，正在整理上下文直接流式回答…'
      : activeSkill
        ? `正在激活「${activeSkill.name}」并用 RAG v2 检索重排个人资料库…`
        : '正在通过个人资料库 RAG v2（全库召回 + 精排重排）匹配切片…',
    elapsedMs: Date.now() - startedAt,
  });

  // Query Purification: during conversation, never drown user query inside 600 chars of JD!
  const ragQuery = [
    userMessageText,
    activeSkill?.ragQueryBoost,
    userMessageText.length < 14 ? job.title : '',
  ]
    .filter(Boolean)
    .join('\n');

  const [ragRes, preSearchHits] = route.skipVaultRag
    ? [
        {
          hits: [] as RagChunkHit[],
          stats: {
            totalSources: 0,
            totalChunks: 0,
            retrievalMode: 'bm25' as const,
            rerankMode: 'local_structural' as const,
            filteredOutCount: 0,
            droppedBelowThreshold: 0,
            neighborExpandedCount: 0,
          },
        },
        [] as MaterialPoolSearchHit[],
      ]
    : await Promise.all([
        retrieveVaultRagChunks({
          userId: input.userId,
          query: ragQuery,
          pinnedMaterialIds,
          embeddingConfig: input.embeddingConfig,
          rerankerConfig: input.rerankerConfig,
          topK: 10,
          maxChunksPerSource: 2,
          expandNeighbors: true,
        }).catch(() => ({
          hits: [] as RagChunkHit[],
          stats: {
            totalSources: 0,
            totalChunks: 0,
            retrievalMode: 'bm25' as const,
            rerankMode: 'local_structural' as const,
            filteredOutCount: 0,
            droppedBelowThreshold: 0,
            neighborExpandedCount: 0,
          },
        })),
        searchMaterialsInPool({
          userId: input.userId,
          query: ragQuery,
          topK: 8,
        }),
      ]);

  const toolTraces: ResumeAgentToolTrace[] = [];
  if (activeSkill) {
    const skillTrace: ResumeAgentToolTrace = {
      tool: 'activate_skill',
      summary: `激活技能「${activeSkill.icon} ${activeSkill.name}」`,
      detail: activeSkill.description,
      elapsedMs: 1,
    };
    toolTraces.push(skillTrace);
    emit({ type: 'tool', trace: skillTrace, elapsedMs: Date.now() - startedAt });
  }
  if (ragRes.hits.length > 0) {
    const rerankLabel =
      ragRes.stats.rerankMode === 'rankllm'
        ? 'RankLLM精排'
        : ragRes.stats.rerankMode === 'cross_encoder'
          ? 'CrossEncoder精排'
          : '结构精排';
    const ragTrace: ResumeAgentToolTrace = {
      tool: 'rag_search_chunks',
      summary: `RAG v2：命中 ${ragRes.hits.length} 条切片（${ragRes.stats.retrievalMode === 'hybrid_rrf' ? 'BM25+向量双路' : 'BM25'} · ${rerankLabel}）`,
      detail: Array.from(new Set(ragRes.hits.map((h) => `《${h.sourceTitle}》`))).slice(0, 4).join('、'),
      elapsedMs: Date.now() - startedAt,
    };
    toolTraces.push(ragTrace);
    emit({ type: 'tool', trace: ragTrace, elapsedMs: Date.now() - startedAt });
  }

  const availableMaterialMap = new Map<string, { id: string; title: string; positioning: string }>();
  for (const m of existingSelectedMaterials) {
    availableMaterialMap.set(m.id, { id: m.id, title: m.title, positioning: m.positioning });
  }
  for (const h of preSearchHits) {
    availableMaterialMap.set(h.material.id, {
      id: h.material.id,
      title: h.material.title,
      positioning: h.material.positioning,
    });
  }
  for (const rh of ragRes.hits) {
    if (rh.sourceType === 'reference_material' && !availableMaterialMap.has(rh.sourceId)) {
      availableMaterialMap.set(rh.sourceId, {
        id: rh.sourceId,
        title: rh.sourceTitle,
        positioning: rh.positioning,
      });
    }
  }

  // Run Context Manager before LLM or offline fallback so memory & rolling summary always stay fresh
  const preContextManaged = assembleManagedAgentContext({
    sections: liveSections,
    intent: detectedIntent,
    provenance: existingProvenance,
    selectedMaterials: existingSelectedMaterials,
    ragHits: ragRes.hits,
    messages: prevMessages,
    prevRollingSummary,
    prevSummarizedCount,
    prevWorkingMemory,
  });

  // Offline / no-model deterministic Q&A fallback
  if (!input.model) {
    if (!input.allowLocalFallback && detectedIntent.policy === 'direct_mutate') {
      throw Object.assign(new Error('请先在右上角「设置」中配置 AI 模型密钥'), { status: 400 });
    }
    const offline = buildOfflineFallbackReply({
      userMessage: userMessageText,
      jobTitle: job.title,
      jobCompany: job.company,
      provenance: existingProvenance,
      selectedMaterials: existingSelectedMaterials,
      hits: preSearchHits,
    });
    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: offline.replyMarkdown,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      detectedIntent,
      ragHitsCount: ragRes.hits.length,
      ...(toolTraces.length > 0 ? { toolTraces } : {}),
      provenanceHighlights: existingProvenance.slice(0, 4),
      followUpSuggestions: offline.followUpSuggestions,
    };
    const nextSession = buildUpdatedSession({
      activeSnapshotId: prevSession?.activeSnapshotId,
      rollingSummary: preContextManaged.updatedRollingSummary,
      summarizedMessageCount: preContextManaged.updatedSummarizedCount,
      workingMemory: preContextManaged.updatedWorkingMemory,
      messages: [...prevMessages, userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    });
    const savedDraft = await saveDraftAgentSessionOnly(input.userId, currentDraft.id, nextSession);
    recordTurnDone({
      mutatedResume: false,
      ragHitsCount: ragRes.hits.length,
      fallback: true,
    });
    return {
      draft: savedDraft,
      resume: { ...liveResume, revision: savedDraft.revision },
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  let guardPrompt = buildHolisticWritingStylePrompt(
    activePack.writingGuard,
    activeStrategy.id,
    activeStrategy.ignoreOriginalBullets,
  );

  const toolObservations: string[] = [];
  const stepTelemetries: HolisticTelemetrySnapshot[] = [];
  const stepThinkingParts: string[] = [];
  let activeSelectedMaterials: HolisticSelectedMaterialItem[] = [...existingSelectedMaterials];
  let activeRagHits: RagChunkHit[] = [...ragRes.hits];
  let selectedMaterialsReplaced = false;
  let templateSwitched = false;
  const settingsChanged: string[] = [];

  let finalActionObj: Record<string, unknown> | null = null;
  let finalRawText = '';

  const canOutputPatch = detectedIntent.policy === 'direct_mutate';
  const effectiveMaxSteps = Math.max(1, route.maxSteps || 1);

  if (route.streamPlainMarkdown && effectiveMaxSteps === 1) {
    const managedCtx = assembleManagedAgentContext({
      sections: liveSections,
      intent: detectedIntent,
      provenance: existingProvenance,
      selectedMaterials: existingSelectedMaterials,
      ragHits: activeRagHits,
      messages: prevMessages,
      prevRollingSummary,
      prevSummarizedCount,
      prevWorkingMemory,
      toolObservations: [],
    });

    const plainPrompt = [
      `你是「${job.company} · ${job.title}」的专属简历定制顾问。候选人正在向你追问当前简历的出处、选材理由或面试防追问问题。`,
      '请直接输出清晰、紧凑、接地气的中文 Markdown 正文回答（不要输出 JSON 外壳或代码块包裹），严格只基于下方当前简历、溯源账本与母稿真实信息作答，不要编造任何数字或经历。',
      '',
      `【当前目标岗位】${job.company} · ${job.title}\nJD 摘要：\n${(job.jd ?? '').slice(0, 1200)}`,
      managedCtx.formattedContext,
      `【本轮用户输入】\n${userMessageText}`,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 22000);

    const streamRes = await streamModelPromptWithTelemetry({
      model: input.model,
      prompt: plainPrompt,
      modelMeta: input.modelMeta,
      customPricing: input.customPricing,
      signal: input.signal,
      startedAt,
      reasoningHint: '已识别为纯追问解答，1 轮直连流式生成中…',
      fallbackGeneratingMsg: '正在流式输出解答…',
      detectSectionHint: () => '正在流式输出解答正文…',
      extractLiveReply: (txt) => stripThinkBlocks(txt),
      onStage: (stage, message, elapsedMs) => {
        emit({ type: 'stage', stage, message, elapsedMs });
      },
      onDelta: (delta) => {
        emit({ type: 'delta', ...delta });
      },
    });
    stepTelemetries.push(streamRes.telemetry);
    if (streamRes.thinkingSummary) stepThinkingParts.push(streamRes.thinkingSummary);
    finalRawText = stripThinkBlocks(streamRes.outputText);
    const parsedPlain = parseJsonObjectRobust(finalRawText);
    finalActionObj = parsedPlain
      ? parsedPlain
      : {
          action: 'respond_only',
          replyMarkdown: finalRawText || '已为你结合当前简历与溯源账本完成解答。',
        };
  } else {
    for (let step = 1; step <= effectiveMaxSteps; step += 1) {
      if (input.signal?.aborted) {
        throw Object.assign(new Error('已手动停止本次 Agent 对话'), {
          status: 499,
          code: 'ABORTED_BY_USER',
        });
      }

      const allowToolCall = step < effectiveMaxSteps;
    const managedCtx = assembleManagedAgentContext({
      sections: liveSections,
      intent: detectedIntent,
      provenance: existingProvenance,
      selectedMaterials: activeSelectedMaterials,
      ragHits: activeRagHits,
      messages: prevMessages,
      prevRollingSummary,
      prevSummarizedCount,
      prevWorkingMemory,
      toolObservations,
    });

    const modeRule =
      detectedIntent.category === 'settings_adjust'
        ? `【自动意图识别结果：${detectedIntent.label} · 调整设置/重选素材】请优先调用 update_studio_settings 或 reselect_materials 完成工作台设置/素材库重选（解锁旧锁材或切换尺度/模板），完成后输出 action="respond_only" 总结本次调整结果（可附带 "proposedAction":{"label":"✨ 按新设置重写简历","promptToExecute":"请按刚更新的尺度与新选素材重排简历"}），绝对不要输出 action="patch_resume"！`
        : detectedIntent.policy === 'never_mutate'
          ? `【自动意图识别结果：${detectedIntent.label} · 禁止改稿】本轮只需查询 RAG / 溯源 / 诊断并给出严谨解答，绝对禁止返回 action="patch_resume"，必须最终返回 action="respond_only"！`
          : detectedIntent.policy === 'propose_with_confirm_button'
            ? `【自动意图识别结果：${detectedIntent.label} · 先出方案不直接覆盖】用户目前处于质疑/试探或审计阶段；如用户需要也可先调用 reselect_materials / update_studio_settings 调整素材或尺度，再输出 action="respond_only" 给出精准诊断与建议方案（可附带 "proposedAction":{"label":"✨ 按此方案执行修改","promptToExecute":"明确的执行改稿指令"} 供用户一键确认）；绝对禁止未经确认擅自返回 action="patch_resume"！`
            : detectedIntent.category === 'full_recompose'
              ? `【自动意图识别结果：${detectedIntent.label} · 全盘重构模式】如果用户提出了新的尺度/模板/重选素材要求，请先调用 update_studio_settings 或 reselect_materials，再输出 action="patch_resume"，在保留公司名称/头衔/在职时间/教育背景硬锚点的前提下，全盘重写 summary、skills、全部 workUpdates 及 projectUpdates（mode="replace_all"），严禁只做局部敷衍微调！`
              : `【自动意图识别结果：${detectedIntent.label} · 精准改稿模式】如用户需要新素材/调尺度，先调用 reselect_materials / update_studio_settings；再输出 action="patch_resume"，只修改目标部分（targetScopes=${JSON.stringify(detectedIntent.targetScopes ?? [])}，targetIndex=${detectedIntent.targetIndex ?? '未指定'}），其他段落保持不动！`;

    const availableScalesDesc = allStrategies.map((s) => `${s.id}(${s.name})`).join('、');
    const availablePacksDesc = [
      'auto(按JD自动匹配)',
      ...allPromptPacks.map((p) => `${p.key}(${p.name})`),
    ].join('、');

    const prompt = [
      `你是「${job.company} · ${job.title}」的专属简历定制 Agent，正在与候选人进行多轮交互。`,
      guardPrompt,
      `【当前岗位 PM 文风：${activePack.name}${activePackAuto ? '（按JD自动匹配）' : ''}】\n可选文风：${availablePacksDesc}\n${activePack.effectiveStages.rewrite}`,
      modeRule,
      activeSkill ? activeSkill.systemPrompt : '',
      `当前拼接尺度：【${activeStrategy.name}】（id=${activeStrategy.id}；可选尺度：${availableScalesDesc}；当前必用锁材数：${pinnedMaterialIds.length}）\n${activeStrategy.workPolicyPrompt}\n${activeStrategy.projectPolicyPrompt}`,
      '【硬锚点铁律】基本信息（姓名/联系/求职岗位）、教育背景、以及每段工作/实习经历的「公司名称、岗位头衔、在职时间」100% 锁死，patch_resume 中绝对禁止编造新雇主公司或修改在职日期。',
      allowToolCall
        ? [
            '你每一轮必须只输出一个合法 JSON 对象，可在以下动作中选择：',
            '1) 调用工具深入查个人资料库，或主动调整工作台设置/重选素材（不再死锁初次选择的8个素材）：',
            '   - 调整工作台设置（改拼接尺度/切换PM文风/解锁或增删必用素材/换简历模板）：{"action":"tool_call","tool":"update_studio_settings","args":{"synthesisScaleId":"可选如reconstruct/graft/faithful","promptPackId":"可选如auto或pm_ai_eval/pm_b2b_abstract/pm_ops_transition/pm_xyz_concise/pm_senior_tradeoff/pm_general_real","pinnedMaterialsAction":"keep|clear|replace|add|remove","materialIds":["可选素材id或标题"],"template":"可选模板id或中文名"},"reason":"说明要调整的设置"}',
            '   - 按新要求脱离旧素材重新筛选全库素材（默认清空旧必用锁材并替换当前参考素材清单）：{"action":"tool_call","tool":"reselect_materials","args":{"query":"检索关键词","count":6,"positioning":"","excludeIds":[],"pinSelected":false,"clearOldPins":true,"replaceActiveList":true},"reason":"说明为什么重选这批素材"}',
            '   - RAG 换词深检切片：{"action":"tool_call","tool":"rag_search_chunks","args":{"query":"搜索关键词"},"reason":"说明检索原因"}',
            '   - 展开某篇文档相邻切片：{"action":"tool_call","tool":"rag_expand_doc","args":{"sourceId":"文档或素材id"},"reason":"说明展开哪篇原文"}',
            '   - 搜素材库全量摘要：{"action":"tool_call","tool":"search_materials","args":{"query":"搜索关键词","positioning":""},"reason":"说明检索原因"}',
            '   - 深读指定素材详情（最多4篇）：{"action":"tool_call","tool":"read_material_detail","args":{"materialIds":["素材id"]},"reason":"说明深读哪几篇"}',
            '   - 查母稿原始条目与完整出处账本：{"action":"tool_call","tool":"inspect_draft_and_provenance","args":{},"reason":"核对底稿与出处"}',
            '2) 仅回答追问 / 差距诊断 / 先给出修改建议方案（不直接改右侧简历）：',
            '   {"action":"respond_only","replyMarkdown":"清晰详细的中文 Markdown 回答","proposedAction"?:{"label":"✨ 按此方案修改","promptToExecute":"明确的修改执行指令"},"followUpSuggestions":["建议下一句追问或微调指令"]}',
            ...(!canOutputPatch
              ? []
              : [
                  '3) 局部或全局精准修改右侧简历（仅传需要修改的模块！不留 `[建议核填...]` 方括号占位符）：',
                  '   {"action":"patch_resume","replyMarkdown":"说明具体改了哪里、新融入了什么资料及原因","snapshotLabel":"短标签如：重构第2段项目","patch":{"summary"?:string,"skills"?:string[],"workUpdates"?:[{"targetIndex":0,"company":"原公司名","anchorId":"原anchorId","bullets":["小标题：正文"],"provenance":{"masterBasis":"","materialIds":[""],"borrowedSummary":"","rationale":""}}],"projectUpdates"?:{"mode":"replace_index|replace_all|append|remove_index","targetIndex":0,"items":[{"header":"项目名称｜担任角色｜YYYY.MM–YYYY.MM","bullets":["小标题：正文"],"provenance":{"masterBasis":"","materialIds":[""],"borrowedSummary":"","rationale":""}}]}},"metricsToVerify":[{"section":"项目经历","label":"项目名","metricText":"30%","context":"请核对","sourceType":"ai_suggested"}],"followUpSuggestions":["..."]}',
                ]),
          ].join('\n')
        : [
            `已到最后一轮收口步骤，请直接输出最终结果 JSON（禁止再输出 tool_call）：`,
            !canOutputPatch
              ? '{"action":"respond_only","replyMarkdown":"...","proposedAction"?:{"label":"...","promptToExecute":"..."},"followUpSuggestions":["..."]}'
              : '{"action":"respond_only" 或 "action":"patch_resume", ...}',
          ].join('\n'),
      '',
      `【当前目标岗位】${job.company} · ${job.title}\nJD 摘要：\n${(job.jd ?? '').slice(0, 1800)}`,
      managedCtx.formattedContext,
      cleanAttachments.length > 0
        ? `【多模态图片输入】用户本轮随消息附带了 ${cleanAttachments.length} 张图片（如 JD 截图、简历排版或参考图表），请认真结合图片与文字要求进行解答或微调。`
        : '',
      `【本轮用户输入】\n${userMessageText}`,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 30000);

    let streamRes: Awaited<ReturnType<typeof streamModelPromptWithTelemetry>>;
    try {
      streamRes = await streamModelPromptWithTelemetry({
        model: input.model,
        prompt,
        ...(cleanAttachments.length > 0 && step === 1
          ? {
              images: cleanAttachments.map((img) => ({
                dataUrl: img.dataUrl,
                mimeType: img.mimeType,
                name: img.name,
              })),
            }
          : {}),
        modelMeta: input.modelMeta,
        customPricing: input.customPricing,
        signal: input.signal,
        startedAt,
        reasoningHint:
          step === 1
            ? `已识别为【${detectedIntent.label}】，正在分析 RAG 资料并组织回应…`
            : 'Agent 正在整合查库结果组织回复或微调方案…',
        fallbackGeneratingMsg: 'Agent 正在生成回应…',
        detectSectionHint: (txt) => {
          if (txt.includes('"patch_resume"')) return '正在精确改写目标简历模块…';
          if (txt.includes('"tool_call"')) return '正在准备调用素材库检索/深读工具…';
          if (txt.includes('"respond_only"')) return '正在整理溯源分析与问答回复…';
          return '正在响应你的对话指令…';
        },
        onStage: (stage, message, elapsedMs) => {
          emit({ type: 'stage', stage, message, elapsedMs });
        },
        extractLiveReply: (txt) => extractPartialJsonStringField(stripThinkBlocks(txt), 'replyMarkdown'),
        onDelta: (delta) => {
          emit({ type: 'delta', ...delta });
        },
      });
    } catch (err) {
      if (cleanAttachments.length > 0 && isVisionUnsupportedError(err)) {
        throw Object.assign(
          new Error(
            `当前模型（${input.modelMeta?.modelId || '当前接口'}）不支持图片多模态输入，请切换支持视觉的模型（如 GPT-4o / Claude / Gemini / Ollama qwen2.5vl），或移除图片后重试。`,
          ),
          { status: 400 },
        );
      }
      throw err;
    }

    stepTelemetries.push(streamRes.telemetry);
    if (streamRes.thinkingSummary) {
      stepThinkingParts.push(
        effectiveMaxSteps > 1 && step > 1
          ? `【第 ${step} 步思考】\n${streamRes.thinkingSummary}`
          : streamRes.thinkingSummary,
      );
    }

    finalRawText = stripThinkBlocks(streamRes.outputText);
    const parsed = parseJsonObjectRobust(finalRawText);
    if (!parsed) {
      finalActionObj = {
        action: 'respond_only',
        replyMarkdown: finalRawText || '已收到你的问题，请告诉我你想查看哪段经历的用料或希望微调哪部分。',
      };
      break;
    }

    const action = String(parsed.action ?? '').trim();
    if (action === 'tool_call' && allowToolCall) {
      const toolName = String(parsed.tool ?? '').trim();
      const args = isRecord(parsed.args) ? parsed.args : {};
      const toolStart = Date.now();

      if (toolName === 'update_studio_settings') {
        const changes: string[] = [];
        const rawScale = typeof args.synthesisScaleId === 'string' ? args.synthesisScaleId.trim() : '';
        if (rawScale) {
          const foundScale = allStrategies.find(
            (s) =>
              s.id === rawScale ||
              s.name.replace('（推荐）', '') === rawScale.replace('（推荐）', '') ||
              s.shortLabel === rawScale,
          );
          if (foundScale) {
            activeStrategy = foundScale;
            guardPrompt = buildHolisticWritingStylePrompt(
              activePack.writingGuard,
              activeStrategy.id,
              activeStrategy.ignoreOriginalBullets,
            );
            changes.push(`拼接尺度 → ${foundScale.name.replace('（推荐）', '')}`);
          }
        }

        const rawPack = typeof args.promptPackId === 'string' ? args.promptPackId.trim() : '';
        if (rawPack) {
          if (rawPack.toLowerCase() === 'auto') {
            activePromptPackPref = 'auto';
            const rec = recommendPromptPackKeyForJob(job);
            const recView = allPromptPacks.find((p) => p.key === rec.packKey);
            if (recView) {
              activePack = toEffectivePromptPack(recView);
              activePackAuto = true;
              promptPackChanged = true;
              guardPrompt = buildHolisticWritingStylePrompt(
                activePack.writingGuard,
                activeStrategy.id,
                activeStrategy.ignoreOriginalBullets,
              );
              changes.push(`PM 文风 → 自动按JD(${activePack.name})`);
            }
          } else {
            const foundPack = findPromptPackByQuery(allPromptPacks, rawPack);
            if (foundPack) {
              activePromptPackPref = foundPack.key;
              activePack = toEffectivePromptPack(foundPack);
              activePackAuto = false;
              promptPackChanged = true;
              guardPrompt = buildHolisticWritingStylePrompt(
                activePack.writingGuard,
                activeStrategy.id,
                activeStrategy.ignoreOriginalBullets,
              );
              changes.push(`PM 文风 → ${foundPack.name}`);
            }
          }
        }

        const pinAction = typeof args.pinnedMaterialsAction === 'string' ? args.pinnedMaterialsAction.trim() : 'keep';
        const rawMatKeys = Array.isArray(args.materialIds)
          ? args.materialIds.map((x) => String(x).trim()).filter(Boolean)
          : [];
        const resolvedIds: string[] = [];
        if (rawMatKeys.length > 0) {
          const catalogRes = await listReferenceMaterials(input.userId, { limit: 200 });
          for (const key of rawMatKeys) {
            const byId = catalogRes.items.find((m) => m.id === key);
            const byTitle = byId ?? catalogRes.items.find((m) => m.title === key || m.title.includes(key));
            if (byTitle) {
              resolvedIds.push(byTitle.id);
              availableMaterialMap.set(byTitle.id, {
                id: byTitle.id,
                title: byTitle.title,
                positioning: byTitle.positioning,
              });
            }
          }
        }

        if (pinAction === 'clear') {
          pinnedMaterialIds = [];
          changes.push('已清空旧必用素材锁定');
        } else if (pinAction === 'replace' && resolvedIds.length > 0) {
          pinnedMaterialIds = Array.from(new Set(resolvedIds)).slice(0, 8);
          changes.push(`必用素材改为 ${pinnedMaterialIds.length} 篇`);
        } else if (pinAction === 'add' && resolvedIds.length > 0) {
          pinnedMaterialIds = Array.from(new Set([...pinnedMaterialIds, ...resolvedIds])).slice(0, 8);
          changes.push(`追加必用素材（现共 ${pinnedMaterialIds.length} 篇）`);
        } else if (pinAction === 'remove' && resolvedIds.length > 0) {
          const rmSet = new Set(resolvedIds);
          pinnedMaterialIds = pinnedMaterialIds.filter((id) => !rmSet.has(id));
          changes.push(`移出指定锁材（现留 ${pinnedMaterialIds.length} 篇）`);
        }

        const rawTpl = typeof args.template === 'string' ? args.template.trim() : '';
        if (rawTpl) {
          const tplMatch =
            ALL_TEMPLATES.find((t) => t.id.toLowerCase() === rawTpl.toLowerCase() || t.label === rawTpl) ??
            ALL_TEMPLATES.find((t) => t.label.includes(rawTpl));
          if (tplMatch && tplMatch.id !== currentDraft.template) {
            const tplUpdated = await updateDraftTemplate(input.userId, currentDraft.id, tplMatch.id, baseDraftRevision);
            if (tplUpdated) {
              currentDraft = tplUpdated;
              baseDraftRevision = tplUpdated.revision;
              templateSwitched = true;
              changes.push(`简历模板 → ${tplMatch.label}`);
            }
          }
        }

        await updateDraftAgentPrefs(input.userId, currentDraft.id, {
          synthesisScaleId: activeStrategy.id,
          promptPackId: activePromptPackPref,
          pinnedMaterialIds,
        });

        for (const c of changes) {
          if (!settingsChanged.includes(c)) settingsChanged.push(c);
        }

        const summary =
          changes.length > 0
            ? `已调整工作台设置：${changes.join(' · ')}`
            : '已核对当前工作台设置（无需变更）';
        const trace: ResumeAgentToolTrace = {
          tool: 'update_studio_settings',
          summary,
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:update_studio_settings]\n${JSON.stringify({
            appliedChanges: changes,
            activeScaleId: activeStrategy.id,
            activeScaleName: activeStrategy.name,
            pinnedMaterialIds,
            template: currentDraft.template,
          })}`,
        );
        continue;
      }

      if (toolName === 'reselect_materials') {
        const query = String(args.query ?? userMessageText).trim() || `${job.title} ${userMessageText}`;
        const count = Math.max(2, Math.min(10, Number(args.count) || 6));
        const positioning = typeof args.positioning === 'string' && args.positioning.trim() ? args.positioning.trim() : undefined;
        const excludeIds = Array.isArray(args.excludeIds)
          ? args.excludeIds.map((x) => String(x).trim()).filter(Boolean)
          : [];
        const clearOldPins = args.clearOldPins !== false;
        const pinSelected = args.pinSelected === true;
        const replaceActiveList = args.replaceActiveList !== false;

        // Fresh retrieval across the entire vault WITHOUT old pinned bias
        const [freshRag, freshPool] = await Promise.all([
          retrieveVaultRagChunks({
            userId: input.userId,
            query,
            sourceTypeFilter: 'reference_material',
            ...(positioning ? { positioningFilter: [positioning] } : {}),
            pinnedMaterialIds: [],
            embeddingConfig: input.embeddingConfig,
            topK: 18,
            maxChunksPerSource: 2,
          }).catch(() => ({ hits: [] as RagChunkHit[], stats: { totalSources: 0, totalChunks: 0, retrievalMode: 'bm25' as const } })),
          searchMaterialsInPool({
            userId: input.userId,
            query,
            ...(positioning ? { positioning } : {}),
            excludeIds,
            topK: 14,
          }),
        ]);

        const excludeSet = new Set(excludeIds);
        const orderedIds: string[] = [];
        const ragReasonById = new Map<string, string>();
        for (const h of freshRag.hits) {
          if (h.sourceType !== 'reference_material' || excludeSet.has(h.sourceId)) continue;
          if (!orderedIds.includes(h.sourceId)) orderedIds.push(h.sourceId);
          if (!ragReasonById.has(h.sourceId)) ragReasonById.set(h.sourceId, `命中切片「${h.headingPath}」`);
        }
        for (const h of freshPool) {
          if (excludeSet.has(h.material.id)) continue;
          if (!orderedIds.includes(h.material.id)) orderedIds.push(h.material.id);
        }

        const chosenIds = orderedIds.slice(0, count);
        const details =
          chosenIds.length > 0
            ? await readMaterialsDeepDetail({
                userId: input.userId,
                materialIds: chosenIds,
                queryText: query,
                maxCharsPerItem: 2800,
              })
            : [];

        const reselectedItems: HolisticSelectedMaterialItem[] = details.map((d) => {
          availableMaterialMap.set(d.id, {
            id: d.id,
            title: d.title,
            positioning: d.positioning,
          });
          return {
            id: d.id,
            title: d.title,
            positioning: d.positioning,
            usageNote: ragReasonById.get(d.id) ?? `按「${query.slice(0, 18)}」重新甄选`,
          };
        });

        if (replaceActiveList && reselectedItems.length > 0) {
          activeSelectedMaterials = reselectedItems;
          selectedMaterialsReplaced = true;
        }
        if (pinSelected && chosenIds.length > 0) {
          pinnedMaterialIds = chosenIds.slice(0, 8);
        } else if (clearOldPins) {
          pinnedMaterialIds = [];
        }

        if (freshRag.hits.length > 0) {
          const newChunkIds = new Set(freshRag.hits.map((h) => h.chunkId));
          activeRagHits = [...freshRag.hits, ...activeRagHits.filter((h) => !newChunkIds.has(h.chunkId))].slice(0, 14);
        }

        await updateDraftAgentPrefs(input.userId, currentDraft.id, {
          synthesisScaleId: activeStrategy.id,
          promptPackId: activePromptPackPref,
          pinnedMaterialIds,
        });

        const changeLabel = `已重选 ${reselectedItems.length} 篇参考素材${clearOldPins && !pinSelected ? '（已解锁旧锁定）' : ''}`;
        if (!settingsChanged.includes(changeLabel)) settingsChanged.push(changeLabel);

        const trace: ResumeAgentToolTrace = {
          tool: 'reselect_materials',
          summary: `重选全库素材「${query.slice(0, 20)}」选中 ${reselectedItems.length} 篇`,
          detail: reselectedItems.map((m) => `《${m.title}》`).join('、'),
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:reselect_materials query="${query}"]\n${JSON.stringify({
            pinnedMaterialIds,
            selectedCount: details.length,
            materials: details.map((d) => ({
              id: d.id,
              title: d.title,
              positioning: d.positioning,
              domains: d.domains,
              fullExcerpt: d.fullExcerpt,
            })),
          })}`,
        );
        continue;
      }

      if (toolName === 'rag_search_chunks') {
        const query = String(args.query ?? userMessageText).trim() || userMessageText;
        const subRag = await retrieveVaultRagChunks({
          userId: input.userId,
          query,
          pinnedMaterialIds,
          embeddingConfig: input.embeddingConfig,
          topK: 8,
          maxChunksPerSource: 2,
        });
        for (const h of subRag.hits) {
          if (h.sourceType === 'reference_material') {
            availableMaterialMap.set(h.sourceId, {
              id: h.sourceId,
              title: h.sourceTitle,
              positioning: h.positioning,
            });
          }
        }
        const trace: ResumeAgentToolTrace = {
          tool: 'rag_search_chunks',
          summary: `RAG 二次深检「${query.slice(0, 20)}」命中 ${subRag.hits.length} 条切片`,
          detail: Array.from(new Set(subRag.hits.map((h) => `《${h.sourceTitle}》`))).slice(0, 4).join('、'),
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:rag_search_chunks query="${query}"]\n${JSON.stringify(
            subRag.hits.map((h) => ({
              sourceId: h.sourceId,
              title: h.sourceTitle,
              headingPath: h.headingPath,
              content: h.content,
            })),
          )}`,
        );
        continue;
      }

      if (toolName === 'rag_expand_doc') {
        const sourceId = String(args.sourceId ?? '').trim();
        const expanded = sourceId
          ? await expandRagDocumentNeighbors({ userId: input.userId, sourceId, limit: 6 })
          : [];
        const trace: ResumeAgentToolTrace = {
          tool: 'rag_expand_doc',
          summary: `展开原文档相邻 ${expanded.length} 个语义切片`,
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:rag_expand_doc sourceId="${sourceId}"]\n${JSON.stringify(
            expanded.map((h) => ({ headingPath: h.headingPath, content: h.content })),
          )}`,
        );
        continue;
      }

      if (toolName === 'search_materials') {
        const query = String(args.query ?? userMessageText).trim() || userMessageText;
        const positioning = typeof args.positioning === 'string' ? args.positioning.trim() : undefined;
        const hits = await searchMaterialsInPool({
          userId: input.userId,
          query,
          ...(positioning ? { positioning } : {}),
          topK: 10,
        });
        for (const h of hits) {
          availableMaterialMap.set(h.material.id, {
            id: h.material.id,
            title: h.material.title,
            positioning: h.material.positioning,
          });
        }
        const trace: ResumeAgentToolTrace = {
          tool: 'search_materials',
          summary: `检索素材库「${query.slice(0, 24)}」命中 ${hits.length} 篇`,
          detail: hits.slice(0, 5).map((h) => `《${h.material.title}》(${h.score}分)`).join('、'),
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:search_materials query="${query}"]\n${JSON.stringify(
            hits.map((h) => ({
              id: h.material.id,
              title: h.material.title,
              positioning: h.material.positioning,
              score: h.score,
              domains: h.material.domains,
              excerpt: h.previewExcerpt,
            })),
          )}`,
        );
        continue;
      }

      if (toolName === 'read_material_detail') {
        const requestedIds = Array.isArray(args.materialIds)
          ? args.materialIds.map(String).filter(Boolean)
          : preSearchHits.slice(0, 3).map((h) => h.material.id);
        const details = await readMaterialsDeepDetail({
          userId: input.userId,
          materialIds: requestedIds,
          queryText: `${userMessageText}\n${job.title}`,
          maxCharsPerItem: 3200,
        });
        for (const d of details) {
          availableMaterialMap.set(d.id, {
            id: d.id,
            title: d.title,
            positioning: d.positioning,
          });
        }
        const trace: ResumeAgentToolTrace = {
          tool: 'read_material_detail',
          summary: `深读 ${details.length} 篇素材原文切片`,
          detail: details.map((d) => `《${d.title}》`).join('、'),
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:read_material_detail]\n${JSON.stringify(
            details.map((d) => ({
              id: d.id,
              title: d.title,
              positioning: d.positioning,
              domains: d.domains,
              fullExcerpt: d.fullExcerpt,
            })),
          )}`,
        );
        continue;
      }

      if (toolName === 'inspect_draft_and_provenance') {
        const trace: ResumeAgentToolTrace = {
          tool: 'inspect_draft_and_provenance',
          summary: `核对母稿事实 (${masterFacts.length} 条) 与溯源配方 (${existingProvenance.length} 段)`,
          elapsedMs: Date.now() - toolStart,
        };
        toolTraces.push(trace);
        emit({ type: 'tool', trace, elapsedMs: Date.now() - startedAt });
        toolObservations.push(
          `[tool:inspect_draft_and_provenance]\n${JSON.stringify({
            masterFactsSample: masterFacts
              .filter((f) => f.confirmed || f.provisional)
              .slice(0, 24)
              .map((f) => ({ section: f.section, group: f.group, kind: f.kind, text: f.text })),
            provenance: existingProvenance,
            metricsToVerify: existingPlan?.metricsToVerify ?? [],
          })}`,
        );
        continue;
      }
    }

    finalActionObj = parsed;
    break;
  }
  }

  const aggregatedTelemetry = accumulateTelemetry(
    stepTelemetries,
    buildTelemetrySnapshot({ durationMs: Date.now() - startedAt }),
  );
  const thinkingSummary =
    stepThinkingParts.length > 0 ? stepThinkingParts.join('\n\n').slice(0, 4000) : undefined;

  const requestedAction = String(finalActionObj?.action ?? 'respond_only').trim();
  const isPatchAllowed =
    canOutputPatch && requestedAction === 'patch_resume' && isRecord(finalActionObj?.patch);

  if (!isPatchAllowed) {
    // Read-Only Q&A OR Propose-First with 1-Click Confirm Button (zero resume mutation)
    const replyMarkdown =
      typeof finalActionObj?.replyMarkdown === 'string' && finalActionObj.replyMarkdown.trim()
        ? finalActionObj.replyMarkdown.trim()
        : typeof finalActionObj?.reply === 'string' && finalActionObj.reply.trim()
          ? finalActionObj.reply.trim()
          : finalRawText || '已为你整理本版简历的参考出处与诊断建议。';

    const followUpSuggestions = Array.isArray(finalActionObj?.followUpSuggestions)
      ? finalActionObj.followUpSuggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];

    let proposedAction: AgentProposedAction | undefined;
    if (detectedIntent.policy === 'propose_with_confirm_button') {
      const rawProp = isRecord(finalActionObj?.proposedAction) ? finalActionObj!.proposedAction : null;
      const scopeHint = detectedIntent.targetScopes?.includes('projects')
        ? '项目经历'
        : detectedIntent.targetScopes?.includes('work')
          ? '工作经历'
          : '对应段落';
      proposedAction = {
        label:
          typeof rawProp?.label === 'string' && rawProp.label.trim()
            ? rawProp.label.trim().slice(0, 32)
            : `✨ 按此方案修改${scopeHint}`,
        promptToExecute:
          typeof rawProp?.promptToExecute === 'string' && rawProp.promptToExecute.trim()
            ? rawProp.promptToExecute.trim()
            : `请按你刚才的分析与建议方案直接修改${scopeHint}：${userMessageText}`,
        ...(activeSkill ? { skillId: activeSkill.id } : {}),
        ...(detectedIntent.targetScopes ? { targetScopes: detectedIntent.targetScopes } : {}),
        ...(detectedIntent.targetIndex !== undefined ? { targetIndex: detectedIntent.targetIndex } : {}),
      };
    }

    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: replyMarkdown,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      detectedIntent,
      executionTier,
      ...(proposedAction ? { proposedAction } : {}),
      ragHitsCount: activeRagHits.length,
      ...(settingsChanged.length > 0 ? { settingsChanged } : {}),
      ...(followUpSuggestions.length > 0 ? { followUpSuggestions } : {}),
      ...(toolTraces.length > 0 ? { toolTraces } : {}),
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
    };

    const nextSession = buildUpdatedSession({
      activeSnapshotId: prevSession?.activeSnapshotId,
      rollingSummary: preContextManaged.updatedRollingSummary,
      summarizedMessageCount: preContextManaged.updatedSummarizedCount,
      workingMemory: preContextManaged.updatedWorkingMemory,
      messages: [...prevMessages, userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    });

    const savedDraft = await saveDraftAgentSessionOnly(
      input.userId,
      currentDraft.id,
      nextSession,
      selectedMaterialsReplaced
        ? {
            selectedMaterials: activeSelectedMaterials,
            synthesisScaleId: activeStrategy.id,
            ...(promptPackChanged ? { promptPackId: activePack.key, promptPackName: activePack.name } : {}),
          }
        : settingsChanged.length > 0 || promptPackChanged
          ? {
              synthesisScaleId: activeStrategy.id,
              ...(promptPackChanged ? { promptPackId: activePack.key, promptPackName: activePack.name } : {}),
            }
          : undefined,
    );
    if (templateSwitched) {
      liveResume = (await resumeRepository.findById(currentDraft.resumeId)) ?? liveResume;
    }
    recordTurnDone({
      mutatedResume: false,
      settingsChanged,
      ragHitsCount: activeRagHits.length,
    });
    return {
      draft: savedDraft,
      resume: { ...liveResume, revision: savedDraft.revision },
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  // Apply Targeted / Full Resume Patch
  emit({
    type: 'stage',
    stage: 'applying',
    message: '正在按你的微调要求精准更新对应简历段落并生成历史版本…',
    elapsedMs: Date.now() - startedAt,
  });

  const patchObj = {
    ...(finalActionObj!.patch as Record<string, unknown>),
    ...(Array.isArray(finalActionObj!.metricsToVerify) ? { metricsToVerify: finalActionObj!.metricsToVerify } : {}),
  };

  const allowedScopes =
    detectedIntent.category === 'targeted_edit' &&
    detectedIntent.targetScopes &&
    detectedIntent.targetScopes.length > 0
      ? detectedIntent.targetScopes
      : undefined;

  const patchApplied = applyAgentPatchToSections({
    liveSections,
    patchObj,
    availableMaterialMap,
    existingMetrics: existingPlan?.metricsToVerify ?? [],
    existingProvenance,
    allowedScopes,
    lockedItems,
  });

  // If patch_resume had zero concrete effective field changes, treat as respond_only cleanly
  if (patchApplied.changedScopes.length === 0) {
    const fallbackReply =
      typeof finalActionObj?.replyMarkdown === 'string' && finalActionObj.replyMarkdown.trim()
        ? finalActionObj.replyMarkdown.trim()
        : patchApplied.skippedLockedLabels.length > 0
          ? `目标条目均已锁定保护（${patchApplied.skippedLockedLabels.join('、')}），右侧简历保持原样。如需修改请先点击对应条目的解锁图标。`
          : '暂未检测到可直接改写的有效段落字段，右侧简历保持原样。请更具体地说明要修改哪一段或如何重拼。';
    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: fallbackReply,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      detectedIntent,
      executionTier,
      ragHitsCount: activeRagHits.length,
      ...(settingsChanged.length > 0 ? { settingsChanged } : {}),
      ...(toolTraces.length > 0 ? { toolTraces } : {}),
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
    };
    const nextSession = buildUpdatedSession({
      activeSnapshotId: prevSession?.activeSnapshotId,
      rollingSummary: preContextManaged.updatedRollingSummary,
      summarizedMessageCount: preContextManaged.updatedSummarizedCount,
      workingMemory: preContextManaged.updatedWorkingMemory,
      messages: [...prevMessages, userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    });
    const savedDraft = await saveDraftAgentSessionOnly(
      input.userId,
      currentDraft.id,
      nextSession,
      selectedMaterialsReplaced
        ? { selectedMaterials: activeSelectedMaterials, synthesisScaleId: activeStrategy.id }
        : undefined,
    );
    if (templateSwitched) {
      liveResume = (await resumeRepository.findById(currentDraft.resumeId)) ?? liveResume;
    }
    recordTurnDone({
      mutatedResume: false,
      settingsChanged,
      ragHitsCount: activeRagHits.length,
    });
    return {
      draft: savedDraft,
      resume: { ...liveResume, revision: savedDraft.revision },
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  const patchTrace: ResumeAgentToolTrace = {
    tool: 'patch_resume',
    summary: `精准更新：${patchApplied.changedScopes.join('、')}`,
    elapsedMs: Date.now() - startedAt,
  };
  toolTraces.push(patchTrace);
  emit({ type: 'tool', trace: patchTrace, elapsedMs: Date.now() - startedAt });

  // Merge newly cited materials into selectedMaterials (starting from freshly re-selected set if replaced)
  const mergedSelectedMap = new Map<string, HolisticSelectedMaterialItem>();
  for (const m of activeSelectedMaterials) mergedSelectedMap.set(m.id, m);
  for (const dm of patchApplied.usedMaterialsDelta) mergedSelectedMap.set(dm.id, dm);

  const followUpSuggestions = Array.isArray(finalActionObj?.followUpSuggestions)
    ? finalActionObj.followUpSuggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
    : ['追问：这次微调改了哪些要点，参考了哪篇素材？', '满意这版，或继续调整其它段落'];

  const nextPlan: HolisticPlanSnapshot = {
    generatedAt: existingPlan?.generatedAt ?? nowIso,
    usedModel: true,
    strategySummary: existingPlan?.strategySummary ?? [`按「${activeStrategy.name} · ${activePack.name}」局部微调定制`],
    selectedMaterials: Array.from(mergedSelectedMap.values()),
    metricsToVerify: patchApplied.nextMetrics,
    synthesisScaleId: activeStrategy.id,
    promptPackId: activePack.key,
    promptPackName: activePack.name,
    provenance: patchApplied.nextProvenance,
    followUpSuggestions,
    ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
    ...(thinkingSummary ? { thinkingSummary } : {}),
  };

  // Ensure a baseline pre-patch snapshot exists if session started without one
  const baseSnapshots = [...(prevSession?.snapshots ?? [])];
  let previousSnapshotId = prevSession?.activeSnapshotId;
  if (baseSnapshots.length === 0) {
    const baselineId = `snap-${crypto.randomUUID().slice(0, 8)}`;
    baseSnapshots.push({
      id: baselineId,
      label: 'S0 · 修改前版本',
      createdAt: nowIso,
      changedScopes: ['修改前基准'],
      sections: liveSections,
      holisticPlan: existingPlan,
    });
    previousSnapshotId = baselineId;
  }

  const snapSeq = baseSnapshots.length + 1;
  const snapshotId = `snap-${crypto.randomUUID().slice(0, 8)}`;
  const msgId = `msg-${crypto.randomUUID().slice(0, 8)}`;
  const snapshotLabelRaw =
    typeof finalActionObj?.snapshotLabel === 'string' && finalActionObj.snapshotLabel.trim()
      ? finalActionObj.snapshotLabel.trim().slice(0, 32)
      : patchApplied.changedScopes.join('·').slice(0, 32);

  const newSnapshot: ResumeAgentSnapshot = {
    id: snapshotId,
    label: `S${snapSeq} · ${snapshotLabelRaw}`,
    createdAt: new Date().toISOString(),
    turnMessageId: msgId,
    changedScopes: patchApplied.changedScopes,
    sections: patchApplied.nextSections,
    holisticPlan: nextPlan,
  };

  const rawReply =
    typeof finalActionObj?.replyMarkdown === 'string' && finalActionObj.replyMarkdown.trim()
      ? finalActionObj.replyMarkdown.trim()
      : `已为你精准更新：**${patchApplied.changedScopes.join('、')}**，其余已确认内容与右侧手改文字均已保留。`;
  const replyMarkdown =
    patchApplied.skippedLockedLabels.length > 0
      ? `${rawReply}\n\n> 🔒 已按你的锁定设置原样保留：${patchApplied.skippedLockedLabels.join('、')}`
      : rawReply;

  const assistantMsg: ResumeAgentMessage = {
    id: msgId,
    role: 'assistant',
    content: replyMarkdown,
    createdAt: newSnapshot.createdAt,
    chatMode,
    mutatedResume: true,
    detectedIntent,
    executionTier,
    ragHitsCount: activeRagHits.length,
    ...(settingsChanged.length > 0 ? { settingsChanged } : {}),
    changedScopes: patchApplied.changedScopes,
    snapshotId,
    ...(previousSnapshotId ? { previousSnapshotId } : {}),
    provenanceHighlights: patchApplied.nextProvenance.slice(0, 4),
    followUpSuggestions,
    toolTraces,
    ...(thinkingSummary ? { thinkingSummary } : {}),
    ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
  };

  const nextSession = buildUpdatedSession({
    activeSnapshotId: snapshotId,
    rollingSummary: preContextManaged.updatedRollingSummary,
    summarizedMessageCount: preContextManaged.updatedSummarizedCount,
    workingMemory: preContextManaged.updatedWorkingMemory,
    messages: [...prevMessages, userMsg, assistantMsg],
    snapshots: [...baseSnapshots, newSnapshot].slice(-15),
    updatedAt: newSnapshot.createdAt,
  });

  const updatedDraft = await applyAgentSectionsAndSession({
    userId: input.userId,
    draftId: currentDraft.id,
    nextSections: patchApplied.nextSections,
    holisticPlan: nextPlan,
    agentSession: nextSession,
    expectedRevision: baseDraftRevision,
  });

  const updatedResume = await resumeRepository.findById(updatedDraft.resumeId);
  if (!updatedResume) {
    throw new Error('读取更新后的简历失败');
  }

  recordTurnDone({
    mutatedResume: true,
    changedScopes: patchApplied.changedScopes,
    settingsChanged,
    ragHitsCount: activeRagHits.length,
  });

  return {
    draft: updatedDraft,
    resume: { ...updatedResume, revision: updatedDraft.revision },
    message: assistantMsg,
    mutatedResume: true,
  };
}
