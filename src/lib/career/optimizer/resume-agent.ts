import { type LanguageModel } from 'ai';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import {
  applyAgentSectionsAndSession,
  getDraft,
  getJob,
  getMaster,
  saveDraftAgentSessionOnly,
} from '../service';
import type { ResumeSection } from '../render';
import type {
  Fact,
  HolisticMetricCheckItem,
  HolisticPlanSnapshot,
  HolisticSelectedMaterialItem,
  ResumeAgentChatMode,
  ResumeAgentMessage,
  ResumeAgentSession,
  ResumeAgentSnapshot,
  ResumeAgentStreamEvent,
  ResumeAgentToolTrace,
  SectionProvenanceItem,
  SynthesisScaleId,
  SynthesisStrategyDefinition,
} from '../types';
import { readMaterialsDeepDetail, searchMaterialsInPool, type MaterialPoolSearchHit } from './context';
import { buildWritingGuardPrompt, resolveEffectivePromptPack } from './prompts';
import {
  cleanBulletText,
  parseJsonObjectRobust,
  streamModelPromptWithTelemetry,
  stripThinkBlocks,
} from './stream-runner';
import { resolveSynthesisStrategy } from './synthesis-presets';
import {
  buildTelemetrySnapshot,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from './telemetry';

export interface RunResumeAgentTurnInput {
  userId: string;
  draftId: string;
  userMessage: string;
  chatMode?: ResumeAgentChatMode;
  synthesisScaleId?: SynthesisScaleId;
  customSynthesisStrategy?: SynthesisStrategyDefinition;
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

const MAX_REACT_STEPS = 3;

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
}): {
  nextSections: ResumeSection[];
  changedScopes: string[];
  nextMetrics: HolisticMetricCheckItem[];
  nextProvenance: SectionProvenanceItem[];
  usedMaterialsDelta: HolisticSelectedMaterialItem[];
} {
  const nextSections = cloneSections(params.liveSections);
  const changedScopes: string[] = [];
  const replacedMetricSections = new Set<string>();
  const newMetrics: HolisticMetricCheckItem[] = [];
  const newProvenance: SectionProvenanceItem[] = [];
  const usedMaterialsDelta: HolisticSelectedMaterialItem[] = [];
  const seenDeltaMat = new Set<string>();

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

  // 1. Optional Summary Update (NEVER touch personal_info / education)
  if (typeof params.patchObj.summary === 'string' && params.patchObj.summary.trim()) {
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

  // 2. Optional Skills Update
  if (Array.isArray(params.patchObj.skills) && params.patchObj.skills.length > 0) {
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
  if (Array.isArray(params.patchObj.workUpdates) && params.patchObj.workUpdates.length > 0) {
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
      // Hard-anchor lock: keep company, position, startDate, endDate, current, location strictly unchanged!
      secItems[matched.itemIdx] = {
        ...secItems[matched.itemIdx],
        highlights: cleanedBullets,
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
  if (isRecord(params.patchObj.projectUpdates)) {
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
  const userMessageText = input.userMessage.trim();
  if (!userMessageText) {
    throw Object.assign(new Error('请输入你想追问或微调的内容'), { status: 400 });
  }

  const currentDraft = await getDraft(input.userId, input.draftId);
  if (!currentDraft) throw Object.assign(new Error('稿件不存在'), { status: 404 });
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentDraft.revision) {
    throw Object.assign(new Error('稿件已被其他操作更新，请刷新后再试'), { status: 409 });
  }

  const [job, master, liveResume] = await Promise.all([
    getJob(input.userId, currentDraft.jobId),
    getMaster(input.userId),
    resumeRepository.findById(currentDraft.resumeId),
  ]);
  if (!job) throw Object.assign(new Error('岗位不存在'), { status: 404 });
  if (!liveResume) throw Object.assign(new Error('对应简历不存在'), { status: 404 });

  const startedAt = Date.now();
  const emit = (event: ResumeAgentStreamEvent) => {
    try {
      input.onEvent?.(event);
    } catch {
      // UI listener failure must never break agent turn
    }
  };

  const chatMode: ResumeAgentChatMode = input.chatMode === 'qa_only' ? 'qa_only' : 'auto';
  const prevSession = currentDraft.overrides.agentSession;
  const activeStrategy = resolveSynthesisStrategy(
    input.synthesisScaleId ?? prevSession?.synthesisScaleId ?? currentDraft.overrides.holisticPlan?.synthesisScaleId,
    input.customSynthesisStrategy ? [input.customSynthesisStrategy] : undefined,
  );
  const pinnedMaterialIds =
    input.pinnedMaterialIds ?? prevSession?.pinnedMaterialIds ?? [];

  const liveSections = cloneSections((liveResume.sections ?? []) as unknown[]);
  const masterFacts = (master?.facts as Fact[] | undefined) ?? currentDraft.facts;
  const existingPlan = currentDraft.overrides.holisticPlan;
  const existingProvenance = existingPlan?.provenance ?? [];
  const existingSelectedMaterials = existingPlan?.selectedMaterials ?? [];

  const nowIso = new Date().toISOString();
  const userMsg: ResumeAgentMessage = {
    id: `msg-${crypto.randomUUID().slice(0, 8)}`,
    role: 'user',
    content: userMessageText,
    createdAt: nowIso,
    chatMode,
  };

  emit({
    type: 'stage',
    stage: 'selecting',
    message: '正在读取当前简历正文、溯源配方并检索匹配素材…',
    elapsedMs: Date.now() - startedAt,
  });

  // 0-token pre-flight search across the full pool
  const preSearchHits = await searchMaterialsInPool({
    userId: input.userId,
    query: `${userMessageText}\n${job.title}\n${(job.jd ?? '').slice(0, 800)}`,
    topK: 10,
  });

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

  // Offline / no-model deterministic Q&A fallback
  if (!input.model) {
    if (!input.allowLocalFallback && chatMode !== 'qa_only') {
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
      provenanceHighlights: existingProvenance.slice(0, 4),
      followUpSuggestions: offline.followUpSuggestions,
    };
    const nextSession: ResumeAgentSession = {
      synthesisScaleId: activeStrategy.id,
      pinnedMaterialIds,
      ...(prevSession?.activeSnapshotId ? { activeSnapshotId: prevSession.activeSnapshotId } : {}),
      messages: [...(prevSession?.messages ?? []), userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    };
    const savedDraft = await saveDraftAgentSessionOnly(input.userId, currentDraft.id, nextSession);
    return {
      draft: savedDraft,
      resume: liveResume,
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  const pack = await resolveEffectivePromptPack(input.userId);
  const guardPrompt = buildWritingGuardPrompt(pack.writingGuard, 'elevate');
  const resumeView = summarizeLiveResumeForPrompt(liveSections, masterFacts);
  const recentMessages = (prevSession?.messages ?? [])
    .slice(-8)
    .map((m) => `${m.role === 'user' ? '用户' : 'Agent'}：${m.content.slice(0, 500)}`)
    .join('\n');

  const toolTraces: ResumeAgentToolTrace[] = [];
  const toolObservations: string[] = [];
  const stepTelemetries: HolisticTelemetrySnapshot[] = [];
  const stepThinkingParts: string[] = [];

  let finalActionObj: Record<string, unknown> | null = null;
  let finalRawText = '';

  for (let step = 1; step <= MAX_REACT_STEPS; step += 1) {
    if (input.signal?.aborted) {
      throw Object.assign(new Error('已手动停止本次 Agent 对话'), {
        status: 499,
        code: 'ABORTED_BY_USER',
      });
    }

    const allowToolCall = step < MAX_REACT_STEPS;
    const preSearchSummary = preSearchHits.map((h) => ({
      id: h.material.id,
      title: h.material.title,
      positioning: h.material.positioning,
      score: h.score,
      domains: h.material.domains.slice(0, 5),
      preview: h.previewExcerpt.slice(0, 260),
    }));

    const modeRule =
      chatMode === 'qa_only'
        ? '【最高锁死约束 · 仅追问不改稿模式】本轮用户开启了「仅追问不改稿」锁。你绝对禁止返回 action="patch_resume"！如果问题需要查库验证可先调工具，最终必须返回 action="respond_only" 回答用户的溯源、材料或诊断问题，绝对不能修改简历！'
        : '【意图分流铁律】1) 当用户在提问、追问选材来源/拼接理由、询问素材库里还有哪些资料、或对照 JD 评估优缺点而未明确要求修改正文时，务必返回 action="respond_only"，严禁擅自改动已定或手编的简历正文！ 2) 只有当用户明确提出修改/重写/补充/压缩某段或整份简历时，才返回 action="patch_resume"，且仅修改用户点名的模块，未点名的部分及右侧人工编辑内容必须原封不动保留！';

    const prompt = [
      `你是「${job.company} · ${job.title}」的专属简历定制 Agent，正在与候选人进行多轮交互。`,
      guardPrompt,
      modeRule,
      `当前拼接尺度：【${activeStrategy.name}】\n${activeStrategy.workPolicyPrompt}\n${activeStrategy.projectPolicyPrompt}`,
      '【硬锚点铁律】基本信息（姓名/联系/求职岗位）、教育背景、以及每段工作/实习经历的「公司名称、岗位头衔、在职时间」100% 锁死，patch_resume 中绝对禁止编造新雇主公司或修改在职日期。',
      allowToolCall
        ? [
            '你每一轮必须只输出一个合法 JSON 对象，可在以下 3 类动作中二/三选一：',
            '1) 调用工具深入查库（如果你尚未看到某篇关键素材全文或需搜新方向）：',
            '   - 搜素材库：{"action":"tool_call","tool":"search_materials","args":{"query":"搜索关键词","positioning":""},"reason":"说明检索原因"}',
            '   - 深读素材全文（最多4篇）：{"action":"tool_call","tool":"read_material_detail","args":{"materialIds":["素材id"]},"reason":"说明深读哪几篇"}',
            '   - 查母稿原始条目与完整溯源账本：{"action":"tool_call","tool":"inspect_draft_and_provenance","args":{},"reason":"核对底稿与溯源"}',
            '2) 仅回答追问/溯源解释/给出建议（不改右侧简历）：',
            '   {"action":"respond_only","replyMarkdown":"清晰详细的中文 Markdown 回答，指出具体素材标题、拼法与原因","followUpSuggestions":["建议下一句追问或微调指令"]}',
            ...(chatMode === 'qa_only'
              ? []
              : [
                  '3) 局部或全局精准修改右侧简历（仅传需要修改的模块！不留 `[建议核填...]` 方括号占位符）：',
                  '   {"action":"patch_resume","replyMarkdown":"说明具体改了哪里、新融入了什么素材及原因","snapshotLabel":"短标签如：重构第2段项目","patch":{"summary"?:string,"skills"?:string[],"workUpdates"?:[{"targetIndex":0,"company":"原公司名","anchorId":"原anchorId","bullets":["小标题：正文"],"provenance":{"masterBasis":"","materialIds":[""],"borrowedSummary":"","rationale":""}}],"projectUpdates"?:{"mode":"replace_index|replace_all|append|remove_index","targetIndex":0,"items":[{"header":"项目名称｜担任角色｜YYYY.MM–YYYY.MM","bullets":["小标题：正文"],"provenance":{"masterBasis":"","materialIds":[""],"borrowedSummary":"","rationale":""}}]}},"metricsToVerify":[{"section":"项目经历","label":"项目名","metricText":"30%","context":"请核对","sourceType":"ai_suggested"}],"followUpSuggestions":["..."]}',
                ]),
          ].join('\n')
        : [
            `已到最后一轮收口步骤，请直接输出最终结果 JSON（禁止再输出 tool_call）：`,
            chatMode === 'qa_only'
              ? '{"action":"respond_only","replyMarkdown":"...","followUpSuggestions":["..."]}'
              : '{"action":"respond_only" 或 "action":"patch_resume", ...}',
          ].join('\n'),
      '',
      `【当前目标岗位】${job.company} · ${job.title}\nJD 摘要：\n${(job.jd ?? '').slice(0, 1800)}`,
      recentMessages ? `【近期对话历史】\n${recentMessages}` : '',
      `【右侧当前实时简历（已含用户手工在线修改内容）】\n${JSON.stringify(resumeView)}`,
      `【当前段落级素材溯源配方账本 provenance】\n${JSON.stringify(existingProvenance)}`,
      `【本版已关联核心素材】\n${JSON.stringify(existingSelectedMaterials)}`,
      `【预检索全库匹配候选素材（Top 10，含未分类切片🧩与行业参考📙）】\n${JSON.stringify(preSearchSummary)}`,
      toolObservations.length > 0
        ? `【你在前几步刚调用工具查到的最新一手资料】\n${toolObservations.join('\n\n')}`
        : '',
      `【本轮用户输入（模式：${chatMode === 'qa_only' ? '仅追问不改稿' : '智能问答或微调'}）】\n${userMessageText}`,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 30000);

    const streamRes = await streamModelPromptWithTelemetry({
      model: input.model,
      prompt,
      modelMeta: input.modelMeta,
      customPricing: input.customPricing,
      signal: input.signal,
      startedAt,
      reasoningHint:
        step === 1
          ? 'Agent 正在研判问题类型并检索可用素材…'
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
      onDelta: (delta) => {
        emit({ type: 'delta', ...delta });
      },
    });

    stepTelemetries.push(streamRes.telemetry);
    if (streamRes.thinkingSummary) {
      stepThinkingParts.push(
        MAX_REACT_STEPS > 1 && step > 1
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

  const aggregatedTelemetry = accumulateTelemetry(
    stepTelemetries,
    buildTelemetrySnapshot({ durationMs: Date.now() - startedAt }),
  );
  const thinkingSummary =
    stepThinkingParts.length > 0 ? stepThinkingParts.join('\n\n').slice(0, 4000) : undefined;

  const requestedAction = String(finalActionObj?.action ?? 'respond_only').trim();
  const isPatchAllowed = chatMode !== 'qa_only' && requestedAction === 'patch_resume' && isRecord(finalActionObj?.patch);

  if (!isPatchAllowed) {
    // Pure Read-Only Q&A / Provenance Reply (zero resume mutation)
    const replyMarkdown =
      typeof finalActionObj?.replyMarkdown === 'string' && finalActionObj.replyMarkdown.trim()
        ? finalActionObj.replyMarkdown.trim()
        : typeof finalActionObj?.reply === 'string' && finalActionObj.reply.trim()
          ? finalActionObj.reply.trim()
          : finalRawText || '已为你整理本版简历的选材依据与分析。';

    const followUpSuggestions = Array.isArray(finalActionObj?.followUpSuggestions)
      ? finalActionObj.followUpSuggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];

    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: replyMarkdown,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      ...(followUpSuggestions.length > 0 ? { followUpSuggestions } : {}),
      ...(toolTraces.length > 0 ? { toolTraces } : {}),
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
    };

    const nextSession: ResumeAgentSession = {
      synthesisScaleId: activeStrategy.id,
      pinnedMaterialIds,
      ...(prevSession?.activeSnapshotId ? { activeSnapshotId: prevSession.activeSnapshotId } : {}),
      messages: [...(prevSession?.messages ?? []), userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    };

    const savedDraft = await saveDraftAgentSessionOnly(input.userId, currentDraft.id, nextSession);
    return {
      draft: savedDraft,
      resume: liveResume,
      message: assistantMsg,
      mutatedResume: false,
    };
  }

  // Apply Targeted / Full Resume Patch
  emit({
    type: 'stage',
    stage: 'applying',
    message: '正在按你的微调要求精准更新对应简历段落并生成版本快照…',
    elapsedMs: Date.now() - startedAt,
  });

  const patchObj = {
    ...(finalActionObj!.patch as Record<string, unknown>),
    ...(Array.isArray(finalActionObj!.metricsToVerify) ? { metricsToVerify: finalActionObj!.metricsToVerify } : {}),
  };

  const patchApplied = applyAgentPatchToSections({
    liveSections,
    patchObj,
    availableMaterialMap,
    existingMetrics: existingPlan?.metricsToVerify ?? [],
    existingProvenance,
  });

  // If patch_resume had zero concrete effective field changes, treat as respond_only cleanly
  if (patchApplied.changedScopes.length === 0) {
    const fallbackReply =
      typeof finalActionObj?.replyMarkdown === 'string' && finalActionObj.replyMarkdown.trim()
        ? finalActionObj.replyMarkdown.trim()
        : '暂未检测到可直接改写的有效段落字段，右侧简历保持原样。请更具体地说明要修改哪一段或如何重拼。';
    const assistantMsg: ResumeAgentMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: fallbackReply,
      createdAt: new Date().toISOString(),
      chatMode,
      mutatedResume: false,
      ...(toolTraces.length > 0 ? { toolTraces } : {}),
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
    };
    const nextSession: ResumeAgentSession = {
      synthesisScaleId: activeStrategy.id,
      pinnedMaterialIds,
      ...(prevSession?.activeSnapshotId ? { activeSnapshotId: prevSession.activeSnapshotId } : {}),
      messages: [...(prevSession?.messages ?? []), userMsg, assistantMsg],
      snapshots: prevSession?.snapshots ?? [],
      updatedAt: assistantMsg.createdAt,
    };
    const savedDraft = await saveDraftAgentSessionOnly(input.userId, currentDraft.id, nextSession);
    return {
      draft: savedDraft,
      resume: liveResume,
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

  // Merge newly cited materials into selectedMaterials
  const mergedSelectedMap = new Map<string, HolisticSelectedMaterialItem>();
  for (const m of existingSelectedMaterials) mergedSelectedMap.set(m.id, m);
  for (const dm of patchApplied.usedMaterialsDelta) mergedSelectedMap.set(dm.id, dm);

  const followUpSuggestions = Array.isArray(finalActionObj?.followUpSuggestions)
    ? finalActionObj.followUpSuggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
    : ['追问：这次微调改了哪些要点，参考了哪篇素材？', '满意这版，或继续调整其它段落'];

  const nextPlan: HolisticPlanSnapshot = {
    generatedAt: existingPlan?.generatedAt ?? nowIso,
    usedModel: true,
    strategySummary: existingPlan?.strategySummary ?? [`按「${activeStrategy.name}」局部微调定制`],
    selectedMaterials: Array.from(mergedSelectedMap.values()),
    metricsToVerify: patchApplied.nextMetrics,
    synthesisScaleId: activeStrategy.id,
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

  const replyMarkdown =
    typeof finalActionObj?.replyMarkdown === 'string' && finalActionObj.replyMarkdown.trim()
      ? finalActionObj.replyMarkdown.trim()
      : `已为你精准更新：**${patchApplied.changedScopes.join('、')}**，其余已确认内容与右侧手改文字均已保留。`;

  const assistantMsg: ResumeAgentMessage = {
    id: msgId,
    role: 'assistant',
    content: replyMarkdown,
    createdAt: newSnapshot.createdAt,
    chatMode,
    mutatedResume: true,
    changedScopes: patchApplied.changedScopes,
    snapshotId,
    ...(previousSnapshotId ? { previousSnapshotId } : {}),
    provenanceHighlights: patchApplied.nextProvenance.slice(0, 4),
    followUpSuggestions,
    toolTraces,
    ...(thinkingSummary ? { thinkingSummary } : {}),
    ...(aggregatedTelemetry ? { telemetry: aggregatedTelemetry } : {}),
  };

  const nextSession: ResumeAgentSession = {
    synthesisScaleId: activeStrategy.id,
    pinnedMaterialIds,
    activeSnapshotId: snapshotId,
    messages: [...(prevSession?.messages ?? []), userMsg, assistantMsg],
    snapshots: [...baseSnapshots, newSnapshot].slice(-15),
    updatedAt: newSnapshot.createdAt,
  };

  const updatedDraft = await applyAgentSectionsAndSession({
    userId: input.userId,
    draftId: currentDraft.id,
    nextSections: patchApplied.nextSections,
    holisticPlan: nextPlan,
    agentSession: nextSession,
    expectedRevision: input.expectedRevision,
  });

  const updatedResume = await resumeRepository.findById(updatedDraft.resumeId);
  if (!updatedResume) {
    throw new Error('读取更新后的简历失败');
  }

  return {
    draft: updatedDraft,
    resume: updatedResume,
    message: assistantMsg,
    mutatedResume: true,
  };
}
