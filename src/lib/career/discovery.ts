import { createHash } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerApplications,
  careerDiscoveredJobs,
  careerDiscoverySettings,
  careerDrafts,
  careerFinals,
  careerJobs,
  careerMasterRevisions,
} from '@/lib/db/schema-career';
import {
  BUILTIN_PLATFORM_PRESETS,
  platformDisplayName,
  type DiscoveredJobView,
  type DiscoveryFitLevel,
  type DiscoveryInterviewMode,
  type DiscoveryJobStatus,
  type DiscoveryListResponse,
  type DiscoveryPlatformConfig,
  type DiscoverySettingsView,
  type DiscoveryStats,
  type MatchBreakdownItem,
  type MatchEvidenceRef,
  type MatchSignal,
  type RawDiscoveredJob,
} from './discovery-types';
import { extractNamedSkills } from './growth';
import { splitRequirements } from './jd';
import { conceptsOf } from './lexicon';
import { eligibleFacts } from './master';
import { createJob, generateDraft } from './service';
import { evaluateJobsWithLens, loadScoringContext } from './matching/evaluator';
import { listMatchLenses } from './matching/lenses';
import { resolveEffectivePromptPack } from './optimizer/prompts';
import { normalize } from './text';
import type { Fact, Overrides, Requirement } from './types';

export * from './discovery-types';

const TRACKING_QUERY_PARAMS = new Set([
  'ka',
  'lid',
  'securityId',
  'expectId',
  'sessionId',
  'spm',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'from',
  'fromType',
]);

const JD_NOISE_LINE_RE =
  /^(?:立即沟通|立即投递|投递简历|申请职位|收藏|取消收藏|举报|分享|微信扫码|扫码下载|查看地图|点击查看|职位详情|工作地址|公司介绍|工商信息|BOSS直聘|猎聘|智联招聘|前程无忧|鱼泡直聘|拉勾网|脉脉)\s*$/i;

const HEADHUNTER_RE = /(?:猎头|猎聘顾问|人才寻访|RPO|代招|推荐职位|人力资源顾问|猎头顾问)/i;
const INACTIVE_HR_RE =
  /(?:半年内活跃|半年前活跃|近半年活跃|月内活跃|30天前|超过\s*\d+\s*天|长时间未登录|不活跃)/i;

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const val = typeof item === 'string' ? item.trim() : '';
    const key = val.toLowerCase();
    if (!val || seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

export function normalizePlatformsConfig(raw: unknown): DiscoveryPlatformConfig[] {
  const inputList = Array.isArray(raw) ? raw : [];
  const byId = new Map<string, Partial<DiscoveryPlatformConfig>>();
  for (const entry of inputList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim().toLowerCase() : '';
    if (!id) continue;
    byId.set(id, {
      id,
      name: typeof obj.name === 'string' ? obj.name.trim() : undefined,
      builtin: typeof obj.builtin === 'boolean' ? obj.builtin : undefined,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : undefined,
      priority: typeof obj.priority === 'number' && Number.isFinite(obj.priority) ? obj.priority : undefined,
      dailyLimit:
        typeof obj.dailyLimit === 'number' && Number.isFinite(obj.dailyLimit)
          ? Math.max(0, Math.min(500, Math.round(obj.dailyLimit)))
          : undefined,
      greetingPolicy:
        obj.greetingPolicy === 'custom_message' ||
        obj.greetingPolicy === 'app_preset' ||
        obj.greetingPolicy === 'manual_only'
          ? obj.greetingPolicy
          : undefined,
      repeatChat: typeof obj.repeatChat === 'boolean' ? obj.repeatChat : undefined,
      baseUrl: typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : undefined,
      note: typeof obj.note === 'string' ? obj.note.trim() : undefined,
    });
  }

  const merged: DiscoveryPlatformConfig[] = BUILTIN_PLATFORM_PRESETS.map((preset) => {
    const override = byId.get(preset.id);
    return {
      ...preset,
      enabled: override?.enabled ?? preset.enabled,
      priority: override?.priority ?? preset.priority,
      dailyLimit: override?.dailyLimit ?? preset.dailyLimit,
      greetingPolicy: override?.greetingPolicy ?? preset.greetingPolicy,
      repeatChat: override?.repeatChat ?? preset.repeatChat,
      baseUrl: override?.baseUrl || preset.baseUrl,
      note: override?.note ?? preset.note,
    };
  });

  const builtinIds = new Set(BUILTIN_PLATFORM_PRESETS.map((p) => p.id));
  let nextPriority = merged.length + 1;
  for (const [id, custom] of byId) {
    if (builtinIds.has(id)) continue;
    if (!custom.name) continue;
    merged.push({
      id,
      name: custom.name,
      builtin: false,
      enabled: custom.enabled ?? true,
      priority: custom.priority ?? nextPriority++,
      dailyLimit: custom.dailyLimit ?? 60,
      greetingPolicy: custom.greetingPolicy ?? 'manual_only',
      repeatChat: custom.repeatChat ?? false,
      baseUrl: custom.baseUrl ?? '',
      note: custom.note,
    });
  }

  return merged.sort((a, b) => a.priority - b.priority);
}

export function cleanJdNoise(raw: string): string {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0 && !JD_NOISE_LINE_RE.test(line));
  return lines.join('\n').trim();
}

export function inferPlatformFromUrl(url: string, fallback = 'boss'): string {
  const lower = url.toLowerCase();
  if (!lower) return fallback;
  if (lower.includes('zhipin.com')) return 'boss';
  if (lower.includes('liepin.com')) return 'liepin';
  if (lower.includes('zhaopin.com')) return 'zhilian';
  if (lower.includes('51job.com')) return '51job';
  if (lower.includes('yupao.com')) return 'yupao';
  if (lower.includes('maimai.cn')) return 'maimai';
  if (lower.includes('lagou.com')) return 'lagou';
  return fallback;
}

export function canonicalizeJobUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_QUERY_PARAMS.has(key) || key.startsWith('utm_')) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    const qs = parsed.searchParams.toString();
    return `${parsed.origin}${parsed.pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return trimmed;
  }
}

export function canonicalizeJobKey(
  platform: string,
  url: string,
  externalId: string | undefined,
  company: string,
  title: string,
): { externalId: string; url: string } {
  const cleanUrl = canonicalizeJobUrl(url);
  const explicitId = (externalId ?? '').trim();
  if (explicitId) {
    return { externalId: explicitId, url: cleanUrl };
  }
  if (cleanUrl) {
    const digest = createHash('sha1').update(`${platform}\0${cleanUrl}`).digest('hex').slice(0, 16);
    return { externalId: `url-${digest}`, url: cleanUrl };
  }
  const digest = createHash('sha1')
    .update(`${platform}\0${normalize(company)}\0${normalize(title)}`)
    .digest('hex')
    .slice(0, 16);
  return { externalId: `sig-${digest}`, url: '' };
}

export function parseSalaryRangeK(salary: string): { minK: number; maxK: number } | null {
  const text = salary.replace(/[,，\s]/g, '').toLowerCase();
  if (!text || /面议/.test(text)) return null;

  const wanMatch = /(\d+(?:\.\d+)?)\s*[-~至—–]\s*(\d+(?:\.\d+)?)\s*万/.exec(text);
  if (wanMatch) {
    return { minK: Number(wanMatch[1]) * 10, maxK: Number(wanMatch[2]) * 10 };
  }

  const kMatch = /(\d+(?:\.\d+)?)\s*[-~至—–]\s*(\d+(?:\.\d+)?)\s*k/.exec(text);
  if (kMatch) {
    return { minK: Number(kMatch[1]), maxK: Number(kMatch[2]) };
  }

  const numRange = /(\d{4,6})\s*[-~至—–]\s*(\d{4,6})/.exec(text);
  if (numRange) {
    return { minK: Math.round(Number(numRange[1]) / 1000), maxK: Math.round(Number(numRange[2]) / 1000) };
  }

  const singleK = /(\d+(?:\.\d+)?)k/.exec(text);
  if (singleK) {
    const val = Number(singleK[1]);
    return { minK: val, maxK: val };
  }
  return null;
}

export function detectExpiredJd(jd: string, now: Date = new Date()): string | null {
  const match =
    /(?:截止(?:日期|时间)|有效期至|投递截止)[：:\s]*(\d{4})[年\-/.](\d{1,2})[月\-/.](\d{1,2})日?/.exec(jd);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const deadline = new Date(year, month - 1, day, 23, 59, 59, 999);
  if (Number.isNaN(deadline.getTime())) return null;
  if (deadline.getTime() < now.getTime()) {
    return `已过截止日期（${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}）`;
  }
  return null;
}

/**
 * Conservative interview mode detector (adapted from Boss-Claw's deterministic rule):
 * Only flags onsite when explicitly stated and not negated (e.g. "无需到场" / "线上即可").
 */
export function detectInterviewMode(text: string): 'online' | 'onsite' | 'unknown' {
  if (!text) return 'unknown';
  if (/线上面试|视频面试|远程面试|无需到场|线上即可|线上初试/.test(text)) {
    return 'online';
  }
  if (/线下面试|现场面试|到场面试|需到公司面试/.test(text)) {
    return 'onsite';
  }
  return 'unknown';
}

export function evaluateDiscoveryFilters(
  job: {
    company: string;
    title: string;
    salary: string;
    hrActive: string;
    headhunter: boolean;
    jd: string;
  },
  settings: DiscoverySettingsView,
  now: Date = new Date(),
): string[] {
  const reasons: string[] = [];
  const companyLower = job.company.trim().toLowerCase();
  const titleAndJdLower = `${job.title}\n${job.jd}`.toLowerCase();

  for (const blocked of settings.companyBlacklist) {
    const clean = blocked.trim().toLowerCase();
    if (clean && companyLower.includes(clean)) {
      reasons.push(`命中公司黑名单：${blocked}`);
      break;
    }
  }

  for (const kw of settings.keywordBlacklist) {
    const clean = kw.trim().toLowerCase();
    if (clean && titleAndJdLower.includes(clean)) {
      reasons.push(`命中关键词黑名单：${kw}`);
      break;
    }
  }

  if (settings.excludeHeadhunter && (job.headhunter || HEADHUNTER_RE.test(`${job.title} ${job.company}`))) {
    reasons.push('过滤猎头/代招岗位');
  }

  if (settings.excludeInactiveHr && job.hrActive && INACTIVE_HR_RE.test(job.hrActive)) {
    reasons.push(`HR 活跃度较低（${job.hrActive}）`);
  }

  const expired = detectExpiredJd(job.jd, now);
  if (expired) {
    reasons.push(expired);
  }

  if (settings.interviewMode !== 'any') {
    const mode = detectInterviewMode(`${job.title}\n${job.jd}`);
    if (mode !== 'unknown' && mode !== settings.interviewMode) {
      reasons.push(
        settings.interviewMode === 'online' ? '要求线下面试（与偏好不符）' : '要求线上面试（与偏好不符）',
      );
    }
  }

  if (settings.minSalaryK > 0) {
    const range = parseSalaryRangeK(job.salary);
    if (range && range.maxK < settings.minSalaryK) {
      reasons.push(`薪资上限 ${range.maxK}K 低于预期 ${settings.minSalaryK}K`);
    }
  }

  return reasons;
}

const CN_DIGIT: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseNumberToken(raw: string): number {
  const trimmed = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed in CN_DIGIT) return CN_DIGIT[trimmed];
  if (trimmed.startsWith('十') && trimmed.length === 2 && trimmed[1] in CN_DIGIT) {
    return 10 + CN_DIGIT[trimmed[1]];
  }
  if (trimmed.endsWith('十') && trimmed.length === 2 && trimmed[0] in CN_DIGIT) {
    return CN_DIGIT[trimmed[0]] * 10;
  }
  if (trimmed.length === 3 && trimmed[1] === '十' && trimmed[0] in CN_DIGIT && trimmed[2] in CN_DIGIT) {
    return CN_DIGIT[trimmed[0]] * 10 + CN_DIGIT[trimmed[2]];
  }
  return 0;
}

function parseYm(token: string): { year: number; month: number } | null {
  const m = /^(\d{4})[./-](\d{1,2})/.exec(token.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || month < 1 || month > 12) return null;
  return { year, month };
}

function durationYearsOfHeader(fact: Fact, now: Date = new Date()): number {
  const entry = fact.entry;
  if (!entry || !entry.start) return 0;
  const start = parseYm(entry.start);
  if (!start) return 0;
  const end = entry.current || /至今|present/i.test(entry.end)
    ? { year: now.getFullYear(), month: now.getMonth() + 1 }
    : parseYm(entry.end);
  if (!end) return 0;
  const months = (end.year - start.year) * 12 + (end.month - start.month + 1);
  return months > 0 ? months / 12 : 0;
}

interface ExtractedThreshold {
  kind: 'years' | 'degree' | 'scale';
  label: string;
  yearsRequired?: number;
  degreeRank?: number;
  rawText: string;
}

const DEGREE_RANK: Record<string, number> = {
  大专: 1,
  专科: 1,
  本科: 2,
  硕士: 3,
  研究生: 3,
  博士: 4,
};

function extractThresholds(text: string): ExtractedThreshold[] {
  const out: ExtractedThreshold[] = [];
  const seen = new Set<string>();

  const yearRe = /([0-9]+|[一二两三四五六七八九十]{1,3})\s*(?:[-~至到]\s*(?:[0-9]+|[一二两三四五六七八九十]{1,3})\s*)?年(?:以上|及以上)?(?:\s*[A-Za-z0-9+#._-\u4e00-\u9fff]{0,12}?)(?:工作)?经验|([0-9]+|[一二两三四五六七八九十]{1,3})\s*年以上/g;
  let m: RegExpExecArray | null;
  while ((m = yearRe.exec(text)) !== null) {
    const token = (m[1] ?? m[2] ?? '').trim();
    const years = parseNumberToken(token);
    if (years > 0) {
      const label = `${token}年经验`;
      if (!seen.has(label)) {
        seen.add(label);
        out.push({ kind: 'years', label, yearsRequired: years, rawText: m[0] });
      }
    }
  }

  if (/博士/.test(text)) {
    out.push({ kind: 'degree', label: '博士学历', degreeRank: 4, rawText: '博士' });
  } else if (/硕士|研究生/.test(text)) {
    out.push({ kind: 'degree', label: '硕士学历', degreeRank: 3, rawText: '硕士' });
  } else if (/统招?本科|本科学历/.test(text)) {
    out.push({ kind: 'degree', label: '本科学历', degreeRank: 2, rawText: '本科' });
  }

  const teamRe = /(?:带领|管理|带队)\s*([0-9]+|[一二两三四五六七八九十]{1,3})\s*人以上/;
  const tm = teamRe.exec(text);
  if (tm) {
    const label = `${tm[1]}人以上管理规模`;
    if (!seen.has(label)) {
      seen.add(label);
      out.push({ kind: 'scale', label, rawText: tm[0] });
    }
  }

  return out;
}

function toEvidenceRef(f: Fact): MatchEvidenceRef {
  return {
    factId: f.id,
    section: f.section,
    group: f.group,
    text: f.text,
  };
}

function highestDegreeInFacts(facts: Fact[]): number {
  let maxRank = 0;
  for (const f of facts) {
    if (f.section !== '教育背景' && !/学历|本科|硕士|研究生|博士/.test(f.text)) continue;
    for (const [k, rank] of Object.entries(DEGREE_RANK)) {
      if (f.text.includes(k) && rank > maxRank) maxRank = rank;
    }
  }
  return maxRank;
}

export interface ScoreDiscoveredJobOptions {
  /** User-confirmed total years of work experience (职业画像「确认工作年限」); null = not confirmed. */
  yearsExperienceOverride?: number | null;
}

/** A years threshold is "generic" when it does not name a concrete tool/skill (e.g. "3年以上工作经验"). */
function isGenericYearsThreshold(t: ExtractedThreshold): boolean {
  return t.kind === 'years' && extractNamedSkills(t.rawText).length === 0;
}

function verifyThreshold(
  t: ExtractedThreshold,
  matchedFacts: Fact[],
  allEligible: Fact[],
  options: ScoreDiscoveredJobOptions = {},
): { verified: boolean; evidenceFacts: MatchEvidenceRef[]; note?: string } {
  if (t.kind === 'years' && t.yearsRequired) {
    const reqYears = t.yearsRequired;
    const override = options.yearsExperienceOverride;
    if (typeof override === 'number' && override > 0 && isGenericYearsThreshold(t)) {
      if (override >= reqYears) {
        return { verified: true, evidenceFacts: [], note: `本人确认 ${override} 年` };
      }
      return { verified: false, evidenceFacts: [], note: `本人确认 ${override} 年，差 ${reqYears - override} 年` };
    }
    // Check explicit mention of >= reqYears in matched facts
    for (const f of matchedFacts) {
      const explicitRe = /([0-9]+|[一二两三四五六七八九十]{1,3})\s*年(?:以上|.*?(?:经验|开发|使用|实施|管理))?/g;
      let em: RegExpExecArray | null;
      while ((em = explicitRe.exec(f.text)) !== null) {
        const val = parseNumberToken(em[1]);
        if (val >= reqYears) {
          return { verified: true, evidenceFacts: [toEvidenceRef(f)] };
        }
      }
    }
    // Check dated headers: if requirement named specific skills/concepts, sum only durations of matched groups;
    // otherwise (generic work experience requirement), sum all dated work experience headers.
    const headers = allEligible.filter((f) => f.kind === 'header' && (f.section === '工作经历' || f.section === '实习经历'));
    const headerByGroup = new Map<string, { fact: Fact; years: number }>();
    for (const h of headers) {
      const yrs = durationYearsOfHeader(h);
      if (yrs > 0 && !headerByGroup.has(h.group)) {
        headerByGroup.set(h.group, { fact: h, years: yrs });
      }
    }
    const candidateGroups = new Set(matchedFacts.map((f) => f.group));
    let totalYears = 0;
    const refs: MatchEvidenceRef[] = [];
    for (const [grp, info] of headerByGroup) {
      if (matchedFacts.length > 0 && !candidateGroups.has(grp)) continue;
      if (matchedFacts.length === 0 && info.fact.section !== '工作经历') continue;
      totalYears += info.years;
      refs.push(toEvidenceRef(info.fact));
    }
    if (totalYears >= reqYears - 0.1) {
      return { verified: true, evidenceFacts: refs };
    }
    return { verified: false, evidenceFacts: [] };
  }

  if (t.kind === 'degree' && t.degreeRank) {
    const rank = highestDegreeInFacts(allEligible);
    if (rank >= t.degreeRank) {
      const eduFacts = allEligible.filter((f) => f.section === '教育背景').slice(0, 2);
      return { verified: true, evidenceFacts: eduFacts.map(toEvidenceRef) };
    }
    return { verified: false, evidenceFacts: [] };
  }

  // Scale threshold verification
  const numNeed = parseNumberToken(/([0-9]+|[一二两三四五六七八九十]{1,3})/.exec(t.label)?.[1] ?? '');
  for (const f of matchedFacts) {
    const pm = /([0-9]+|[一二两三四五六七八九十]{1,3})\s*(?:人|名)/.exec(f.text);
    if (pm && parseNumberToken(pm[1]) >= numNeed) {
      return { verified: true, evidenceFacts: [toEvidenceRef(f)] };
    }
  }
  return { verified: false, evidenceFacts: [] };
}

export function scoreDiscoveredJob(
  jd: string,
  requirements: Requirement[],
  masterFacts: Fact[],
  options: ScoreDiscoveredJobOptions = {},
): {
  matchScore: number;
  fitLevel: DiscoveryFitLevel;
  missingSkills: string[];
  highlights: string[];
  matchBreakdown: MatchBreakdownItem[];
} {
  const eligible = eligibleFacts(masterFacts);
  const usable = eligible.filter((f) => f.kind === 'bullet' || f.section === '专业技能');
  if (usable.length === 0 || (!jd.trim() && requirements.length === 0)) {
    return {
      matchScore: 0,
      fitLevel: 'unknown',
      missingSkills: [],
      highlights: [],
      matchBreakdown: [],
    };
  }

  const factCorpusMap = new Map<string, string>();
  const factConceptsMap = new Map<string, Set<string>>();
  const masterConcepts = new Set<string>();
  for (const f of usable) {
    factCorpusMap.set(f.id, normalize(`${f.group} ${f.text} ${f.tags.join(' ')}`));
    const cs = conceptsOf(`${f.group} ${f.text}`);
    factConceptsMap.set(f.id, cs);
    for (const c of cs) masterConcepts.add(c);
  }
  const masterCorpus = normalize(usable.map((f) => f.text).join(' '));

  if (requirements.length === 0) {
    const jdConcepts = conceptsOf(jd);
    const jdSkills = extractNamedSkills(jd);
    const missing = jdSkills.filter((s) => !masterCorpus.includes(normalize(s))).slice(0, 6);
    const thresholds = extractThresholds(jd);
    const hasUnverified = thresholds.some((t) => !verifyThreshold(t, usable, eligible, options).verified);
    if (jdConcepts.size === 0 && jdSkills.length === 0) {
      const baseScore = hasUnverified ? 45 : 50;
      return { matchScore: baseScore, fitLevel: hasUnverified ? 'cautious' : 'match', missingSkills: missing, highlights: [], matchBreakdown: [] };
    }
    const conceptHit = [...jdConcepts].filter((c) => masterConcepts.has(c)).length;
    const skillHit = jdSkills.length - missing.length;
    const total = Math.max(1, jdConcepts.size + jdSkills.length);
    let score = Math.min(100, Math.round(((conceptHit + skillHit) / total) * 100));
    if (hasUnverified || missing.length > 0) {
      score = Math.min(score, 74);
    }
    const fitLevel: DiscoveryFitLevel =
      score >= 75 && !hasUnverified && missing.length === 0
        ? 'strong'
        : score >= 55
          ? 'match'
          : score >= 35
            ? 'cautious'
            : 'unfit';
    return { matchScore: score, fitLevel, missingSkills: missing, highlights: [], matchBreakdown: [] };
  }

  let totalWeight = 0;
  let earnedWeight = 0;
  let hasMandatoryGapOrUnverified = false;
  let hasAnyUnverified = false;
  const missingSet = new Map<string, string>();
  const highlights: string[] = [];
  const matchBreakdown: MatchBreakdownItem[] = [];

  for (const req of requirements) {
    const weight = req.kind === '硬性要求' ? 2 : req.kind === '职责' ? 1.2 : 0.8;
    totalWeight += weight;

    const reqTools = extractNamedSkills(req.text);
    const matchedToolFacts = new Map<string, Fact[]>();
    const missingTools: string[] = [];
    for (const tool of reqTools) {
      const normTool = normalize(tool);
      const hits = usable.filter((f) => (factCorpusMap.get(f.id) ?? '').includes(normTool));
      if (hits.length > 0) {
        matchedToolFacts.set(tool, hits);
      } else {
        missingTools.push(tool);
      }
    }

    const reqConcepts = req.concepts ?? [];
    const matchedConcepts = reqConcepts.filter((c) => masterConcepts.has(c));
    const matchedConceptFacts = new Map<string, Fact[]>();
    for (const c of matchedConcepts) {
      const hits = usable.filter((f) => factConceptsMap.get(f.id)?.has(c));
      if (hits.length > 0) matchedConceptFacts.set(c, hits);
    }

    // Union of all facts backing skills or concepts for this requirement
    const allMatchedFactMap = new Map<string, Fact>();
    for (const hits of matchedToolFacts.values()) {
      for (const f of hits) allMatchedFactMap.set(f.id, f);
    }
    for (const hits of matchedConceptFacts.values()) {
      for (const f of hits) allMatchedFactMap.set(f.id, f);
    }
    const matchedFacts = Array.from(allMatchedFactMap.values());

    // Build granular signals for tools, concepts, and thresholds
    const signals: MatchSignal[] = [];
    for (const tool of reqTools) {
      const hits = matchedToolFacts.get(tool);
      if (hits && hits.length > 0) {
        signals.push({
          label: `${tool} 有证据`,
          status: 'evidenced',
          evidenceFacts: hits.slice(0, 4).map(toEvidenceRef),
        });
      } else {
        signals.push({
          label: `${tool} 缺证据`,
          status: 'missing',
          evidenceFacts: [],
        });
      }
    }

    if (reqTools.length === 0) {
      for (const c of reqConcepts.slice(0, 3)) {
        const hits = matchedConceptFacts.get(c);
        if (hits && hits.length > 0) {
          signals.push({
            label: `${c} 有证据`,
            status: 'evidenced',
            evidenceFacts: hits.slice(0, 3).map(toEvidenceRef),
          });
        } else {
          signals.push({
            label: `${c} 缺证据`,
            status: 'missing',
            evidenceFacts: [],
          });
        }
      }
    }

    const thresholds = extractThresholds(req.text);
    const unverifiedLabels: string[] = [];
    for (const t of thresholds) {
      const check = verifyThreshold(t, matchedFacts, eligible, options);
      if (check.verified) {
        signals.push({
          label: `${t.label}已核实${check.note ? `（${check.note}）` : ''}`,
          status: 'evidenced',
          evidenceFacts: check.evidenceFacts.slice(0, 3),
        });
      } else {
        const label = check.note ? `${t.label}未满足（${check.note}）` : `${t.label}待核实`;
        unverifiedLabels.push(label);
        signals.push({
          label,
          status: 'unverified',
          evidenceFacts: [],
        });
      }
    }

    let ratio = 0;
    if (reqTools.length > 0 && reqConcepts.length > 0) {
      const toolRatio = (reqTools.length - missingTools.length) / reqTools.length;
      const conceptRatio = matchedConcepts.length / reqConcepts.length;
      ratio = toolRatio * 0.6 + conceptRatio * 0.4;
    } else if (reqTools.length > 0) {
      ratio = (reqTools.length - missingTools.length) / reqTools.length;
    } else if (reqConcepts.length > 0) {
      ratio = matchedConcepts.length / reqConcepts.length;
    } else {
      ratio = thresholds.length > 0 && unverifiedLabels.length === 0 ? 0.8 : 0.4;
    }

    const hasReqUnverified = unverifiedLabels.length > 0;
    if (hasReqUnverified) {
      hasAnyUnverified = true;
      // Never treat a threshold-unverified requirement as 100% satisfied
      ratio = Math.min(ratio, 0.55);
    }
    if (req.kind === '硬性要求' && (hasReqUnverified || missingTools.length > 0 || ratio < 0.6)) {
      hasMandatoryGapOrUnverified = true;
    }

    earnedWeight += weight * ratio;

    const evidenceRefs = matchedFacts.slice(0, 4).map(toEvidenceRef);
    const itemStatus: MatchBreakdownItem['status'] =
      ratio >= 0.6 && !hasReqUnverified && missingTools.length === 0
        ? 'evidenced'
        : matchedFacts.length > 0 || ratio > 0
          ? 'partial_unverified'
          : 'gap';

    matchBreakdown.push({
      requirementId: req.id,
      kind: req.kind,
      text: req.text,
      status: itemStatus,
      signals,
      evidenceFacts: evidenceRefs,
    });

    // Only list full sentence as highlight when not blocked by unverified thresholds or missing named tools
    if (itemStatus === 'evidenced' && highlights.length < 4) {
      highlights.push(req.text.slice(0, 80));
    }

    for (const tool of missingTools) {
      const key = normalize(tool);
      if (key && !missingSet.has(key)) missingSet.set(key, tool);
    }
    if (reqTools.length === 0 && ratio < 0.4) {
      for (const c of reqConcepts) {
        if (!masterConcepts.has(c)) {
          const key = normalize(c);
          if (key && !missingSet.has(key)) missingSet.set(key, c);
        }
      }
    }
  }

  let matchScore = Math.min(100, Math.max(0, Math.round((earnedWeight / Math.max(1, totalWeight)) * 100)));
  if (hasMandatoryGapOrUnverified || hasAnyUnverified) {
    matchScore = Math.min(matchScore, 74);
  }
  const fitLevel: DiscoveryFitLevel =
    matchScore >= 75 && !hasMandatoryGapOrUnverified && !hasAnyUnverified
      ? 'strong'
      : matchScore >= 55
        ? 'match'
        : matchScore >= 35
          ? 'cautious'
          : 'unfit';

  return {
    matchScore,
    fitLevel,
    missingSkills: Array.from(missingSet.values()).slice(0, 8),
    highlights,
    matchBreakdown,
  };
}

// ───────────── Pluggable Importers ─────────────

function pickField(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return '';
}

function parseSingleTextBlock(block: string, defaultPlatform: string): RawDiscoveredJob | null {
  const clean = block.trim();
  if (!clean) return null;

  let company = '';
  let title = '';
  let salary = '';
  let city = '';
  let experience = '';
  let education = '';
  let hrName = '';
  let hrActive = '';
  let url = '';
  let platform = defaultPlatform;
  const jdLines: string[] = [];

  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const urlMatch = /(https?:\/\/[^\s)>"']+)/i.exec(line);
    if (!url && urlMatch && /^(?:链接|网址|url|link|岗位链接|职位链接)?[：:\s]*/i.test(line)) {
      url = urlMatch[1];
      if (/^(?:链接|网址|url|link|岗位链接|职位链接)[：:]/i.test(line)) continue;
    }

    const kv = /^(公司|企业|公司名称|岗位|职位|岗位名称|职位名称|薪资|薪酬|城市|地点|工作地点|经验|学历|HR|招聘人|活跃度|HR活跃度|平台|来源)\s*[：:]\s*(.+)$/i.exec(line);
    if (kv) {
      const label = kv[1].toLowerCase();
      const val = kv[2].trim();
      if (/公司|企业/.test(label)) company = company || val;
      else if (/岗位|职位/.test(label)) title = title || val;
      else if (/薪资|薪酬/.test(label)) salary = salary || val;
      else if (/城市|地点/.test(label)) city = city || val;
      else if (/经验/.test(label)) experience = experience || val;
      else if (/学历/.test(label)) education = education || val;
      else if (/活跃/.test(label)) hrActive = hrActive || val;
      else if (/hr|招聘人/.test(label)) hrName = hrName || val;
      else if (/平台|来源/.test(label)) platform = val.toLowerCase();
      continue;
    }

    jdLines.push(line);
  }

  if (!url) {
    const urlAny = /(https?:\/\/[^\s)>"']+)/i.exec(clean);
    if (urlAny) url = urlAny[1];
  }
  platform = inferPlatformFromUrl(url, platform);

  if (!title && jdLines.length > 0) {
    const first = jdLines[0];
    const parts = first.split(/\s*[·|\-—/]\s*/);
    if (parts.length >= 2 && parts[0].length <= 32 && parts[1].length <= 32) {
      company = company || parts[0].trim();
      title = parts[1].trim();
      if (parts[2] && !salary && /\d/.test(parts[2])) salary = parts[2].trim();
    } else if (first.length <= 40) {
      title = first;
    }
  }

  if (!company) company = '未标注公司';
  if (!title) title = '未命名岗位';

  const jd = cleanJdNoise(jdLines.join('\n') || clean);
  return {
    platform,
    company,
    title,
    salary,
    city,
    experience,
    education,
    hrName,
    hrActive,
    url,
    jd,
  };
}

export function parsePastedJobsText(text: string, defaultPlatform = 'boss'): RawDiscoveredJob[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const blocks = trimmed
    .split(/\n\s*(?:---|===|———)\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out: RawDiscoveredJob[] = [];
  for (const block of blocks) {
    const parsed = parseSingleTextBlock(block, defaultPlatform);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function parseStructuredJobsJson(payload: unknown, defaultPlatform = 'boss'): RawDiscoveredJob[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) {
    rows = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.jobs)) rows = obj.jobs;
    else if (Array.isArray(obj.items)) rows = obj.items;
    else if (Array.isArray(obj.data)) rows = obj.data;
    else if (Array.isArray(obj.records)) rows = obj.records;
    else rows = [obj];
  }

  const out: RawDiscoveredJob[] = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const company = pickField(rec, ['company', 'companyName', 'company_name', 'brandName', 'corpName']);
    const title = pickField(rec, ['title', 'jobName', 'job_name', 'position', 'name']);
    if (!company && !title) continue;
    const url = pickField(rec, ['url', 'jobUrl', 'job_url', 'link', 'href']);
    const rawPlatform = pickField(rec, ['platform', 'source', 'site']).toLowerCase();
    const platform = rawPlatform || inferPlatformFromUrl(url, defaultPlatform);
    const jd = cleanJdNoise(
      pickField(rec, ['jd', 'description', 'job_info', 'jobInfo', 'jobDesc', 'content', 'detail']),
    );
    out.push({
      platform,
      externalId: pickField(rec, ['externalId', 'external_id', 'jobId', 'job_id', 'encryptJobId', 'id']),
      company: company || '未标注公司',
      title: title || '未命名岗位',
      salary: pickField(rec, ['salary', 'salaryDesc', 'salary_desc', 'pay']),
      city: pickField(rec, ['city', 'cityName', 'location', 'workCity']),
      experience: pickField(rec, ['experience', 'jobExperience', 'workYears']),
      education: pickField(rec, ['education', 'jobDegree', 'degree']),
      hrName: pickField(rec, ['hrName', 'hr_name', 'bossName', 'recruiter']),
      hrActive: pickField(rec, ['hrActive', 'hr_active', 'activeTimeDesc', 'hrStatus', 'activeStatus']),
      headhunter: Boolean(rec.headhunter || rec.isHeadhunter || rec.is_hunter),
      publishTime: pickField(rec, ['publishTime', 'publish_time', 'publishedAt']),
      url,
      jd,
      sourceMeta: {
        ...(rec.sourceMeta && typeof rec.sourceMeta === 'object'
          ? (rec.sourceMeta as Record<string, unknown>)
          : {}),
        importedFrom:
          rec.sourceMeta &&
          typeof rec.sourceMeta === 'object' &&
          typeof (rec.sourceMeta as Record<string, unknown>).importedFrom === 'string'
            ? (rec.sourceMeta as Record<string, unknown>).importedFrom
            : 'json',
      },
    });
  }
  return out;
}

function splitCsvRow(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseCsvJobs(csvText: string, defaultPlatform = 'boss'): RawDiscoveredJob[] {
  const clean = csvText.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const delimiter = lines[0].includes('\t') && !lines[0].includes(',') ? '\t' : ',';
  const headers = splitCsvRow(lines[0], delimiter).map((h) => h.toLowerCase());

  const findCol = (candidates: string[]) => headers.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));
  const idxCompany = findCol(['公司', 'company', 'corp']);
  const idxTitle = findCol(['岗位', '职位', 'title', 'position', 'job']);
  const idxSalary = findCol(['薪资', 'salary', 'pay']);
  const idxCity = findCol(['城市', '地点', 'city', 'location']);
  const idxUrl = findCol(['链接', '网址', 'url', 'link', 'href']);
  const idxJd = findCol(['岗位描述', '职位描述', 'jd', 'description', '要求', 'detail']);
  const idxPlatform = findCol(['平台', '来源', 'platform', 'source']);
  const idxHrActive = findCol(['活跃', 'hractive', 'active']);

  if (idxCompany < 0 && idxTitle < 0) return [];
  const out: RawDiscoveredJob[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvRow(lines[i], delimiter);
    const company = idxCompany >= 0 ? (cols[idxCompany] ?? '').trim() : '';
    const title = idxTitle >= 0 ? (cols[idxTitle] ?? '').trim() : '';
    if (!company && !title) continue;
    const url = idxUrl >= 0 ? (cols[idxUrl] ?? '').trim() : '';
    const plat = idxPlatform >= 0 ? (cols[idxPlatform] ?? '').trim().toLowerCase() : '';
    out.push({
      platform: plat || inferPlatformFromUrl(url, defaultPlatform),
      company: company || '未标注公司',
      title: title || '未命名岗位',
      salary: idxSalary >= 0 ? (cols[idxSalary] ?? '').trim() : '',
      city: idxCity >= 0 ? (cols[idxCity] ?? '').trim() : '',
      hrActive: idxHrActive >= 0 ? (cols[idxHrActive] ?? '').trim() : '',
      url,
      jd: idxJd >= 0 ? cleanJdNoise(cols[idxJd] ?? '') : '',
      sourceMeta: { importedFrom: 'csv' },
    });
  }
  return out;
}

function normalizePlatformToken(raw: string, url: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return inferPlatformFromUrl(url, 'boss');
  if (lower.includes('boss') || lower.includes('zhipin')) return 'boss';
  if (lower.includes('liepin') || lower.includes('猎聘')) return 'liepin';
  if (lower.includes('zhilian') || lower.includes('智联')) return 'zhilian';
  if (lower.includes('51job') || lower.includes('job51') || lower.includes('前程')) return '51job';
  if (lower.includes('yupao') || lower.includes('鱼泡')) return 'yupao';
  if (lower.includes('maimai') || lower.includes('脉脉')) return 'maimai';
  if (lower.includes('lagou') || lower.includes('拉勾')) return 'lagou';
  return lower;
}

/**
 * Reads an external `getjobs.db` SQLite file (from loks666/get_jobs) in read-only mode.
 * Inspects table schemas dynamically so schema variations never crash the importer.
 */
export function parseGetJobsSqlite(buffer: Buffer): {
  jobs: RawDiscoveredJob[];
  blacklistedCompanies: string[];
} {
  if (!buffer || buffer.length < 16 || buffer.subarray(0, 15).toString('utf8') !== 'SQLite format 3') {
    throw Object.assign(new Error('文件不是有效的 SQLite 数据库（例如 getjobs.db）'), { status: 400 });
  }
  const tempFile = join(tmpdir(), `career-getjobs-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  writeFileSync(tempFile, buffer);

  let extDb: Database.Database | null = null;
  try {
    extDb = new Database(tempFile, { readonly: true });
    const tables = extDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;

    const jobs: RawDiscoveredJob[] = [];
    const blacklist = new Set<string>();

    for (const { name } of tables) {
      const safeName = `"${name.replace(/"/g, '""')}"`;
      const cols = extDb.prepare(`PRAGMA table_info(${safeName})`).all() as Array<{ name: string }>;
      const colNames = cols.map((c) => c.name);
      const lowerMap = new Map(colNames.map((c) => [c.toLowerCase(), c]));
      const pickCol = (candidates: string[]) => {
        for (const cand of candidates) {
          const hit = lowerMap.get(cand);
          if (hit) return hit;
        }
        return null;
      };

      // Extract blacklist entries if the table looks like a blacklist/config store
      if (/blacklist/i.test(name)) {
        const nameCol = pickCol(['company_name', 'company', 'name', 'keyword', 'value']);
        if (nameCol) {
          const rows = extDb.prepare(`SELECT "${nameCol}" AS val FROM ${safeName} LIMIT 500`).all() as Array<{
            val: unknown;
          }>;
          for (const row of rows) {
            if (typeof row.val === 'string' && row.val.trim()) blacklist.add(row.val.trim());
          }
        }
        continue;
      }

      const companyCol = pickCol(['company_name', 'company', 'corp_name', 'brand_name']);
      const titleCol = pickCol(['job_name', 'title', 'position', 'job_title']);
      if (!companyCol || !titleCol) continue;

      const salaryCol = pickCol(['salary', 'salary_desc']);
      const cityCol = pickCol(['city', 'work_city', 'location']);
      const urlCol = pickCol(['href', 'url', 'job_url', 'link']);
      const jdCol = pickCol(['job_info', 'jd', 'description', 'job_desc', 'detail']);
      const hrCol = pickCol(['hr_name', 'boss_name', 'recruiter']);
      const activeCol = pickCol(['hr_active', 'active_status', 'hr_status']);
      const platformCol = pickCol(['platform', 'source', 'job_type']);
      const extIdCol = pickCol(['encrypt_job_id', 'job_id', 'external_id', 'id']);
      const statusCol = pickCol(['status', 'delivery_status', 'is_delivered']);

      const rows = extDb.prepare(`SELECT * FROM ${safeName} LIMIT 1000`).all() as Array<Record<string, unknown>>;
      for (const row of rows) {
        const company = String(row[companyCol] ?? '').trim();
        const title = String(row[titleCol] ?? '').trim();
        if (!company && !title) continue;
        const url = urlCol ? String(row[urlCol] ?? '').trim() : '';
        const rawPlat = platformCol ? String(row[platformCol] ?? '') : '';
        const platform = normalizePlatformToken(rawPlat || (/liepin/i.test(name) ? 'liepin' : ''), url);
        const statusVal = statusCol ? String(row[statusCol] ?? '').toLowerCase() : '';
        const applied = statusVal === '1' || statusVal === 'true' || statusVal === 'applied' || statusVal === 'success';
        jobs.push({
          platform,
          externalId: extIdCol && row[extIdCol] != null ? String(row[extIdCol]) : undefined,
          company: company || '未标注公司',
          title: title || '未命名岗位',
          salary: salaryCol ? String(row[salaryCol] ?? '').trim() : '',
          city: cityCol ? String(row[cityCol] ?? '').trim() : '',
          hrName: hrCol ? String(row[hrCol] ?? '').trim() : '',
          hrActive: activeCol ? String(row[activeCol] ?? '').trim() : '',
          url,
          jd: jdCol ? cleanJdNoise(String(row[jdCol] ?? '')) : '',
          status: applied ? 'applied' : 'new',
          sourceMeta: { importedFrom: 'getjobs.db', table: name },
        });
      }
    }

    if (jobs.length === 0 && blacklist.size === 0) {
      throw Object.assign(new Error('未在该 SQLite 数据库中识别到岗位或黑名单记录'), { status: 400 });
    }
    return { jobs, blacklistedCompanies: Array.from(blacklist) };
  } finally {
    try {
      extDb?.close();
    } catch {
      // ignore close errors
    }
    try {
      unlinkSync(tempFile);
    } catch {
      // ignore cleanup errors
    }
  }
}

// ───────────── DB Persistence & Business Service ─────────────

function rowToSettings(row: Record<string, unknown> | undefined): DiscoverySettingsView {
  return {
    platforms: normalizePlatformsConfig(row?.platforms),
    companyBlacklist: normalizeStringList(row?.companyBlacklist),
    keywordBlacklist: normalizeStringList(row?.keywordBlacklist),
    excludeHeadhunter: Boolean(row?.excludeHeadhunter ?? false),
    excludeInactiveHr: row?.excludeInactiveHr === undefined ? true : Boolean(row.excludeInactiveHr),
    interviewMode:
      row?.interviewMode === 'online' || row?.interviewMode === 'onsite' ? row.interviewMode : 'any',
    minSalaryK: typeof row?.minSalaryK === 'number' && Number.isFinite(row.minSalaryK) ? Math.max(0, row.minSalaryK) : 0,
    customGreetingPrompt: typeof row?.customGreetingPrompt === 'string' ? row.customGreetingPrompt : '',
    updatedAt: row?.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
  };
}

export async function getDiscoverySettings(userId: string): Promise<DiscoverySettingsView> {
  await dbReady;
  const rows = await db
    .select()
    .from(careerDiscoverySettings)
    .where(eq(careerDiscoverySettings.userId, userId))
    .limit(1);
  return rowToSettings(rows[0] as Record<string, unknown> | undefined);
}

export async function saveDiscoverySettings(
  userId: string,
  patch: Partial<{
    platforms: DiscoveryPlatformConfig[];
    companyBlacklist: string[];
    keywordBlacklist: string[];
    excludeHeadhunter: boolean;
    excludeInactiveHr: boolean;
    interviewMode: DiscoveryInterviewMode;
    minSalaryK: number;
    customGreetingPrompt: string;
  }>,
): Promise<DiscoverySettingsView> {
  await dbReady;
  const current = await getDiscoverySettings(userId);
  const next: DiscoverySettingsView = {
    platforms: patch.platforms !== undefined ? normalizePlatformsConfig(patch.platforms) : current.platforms,
    companyBlacklist:
      patch.companyBlacklist !== undefined ? normalizeStringList(patch.companyBlacklist) : current.companyBlacklist,
    keywordBlacklist:
      patch.keywordBlacklist !== undefined ? normalizeStringList(patch.keywordBlacklist) : current.keywordBlacklist,
    excludeHeadhunter: patch.excludeHeadhunter ?? current.excludeHeadhunter,
    excludeInactiveHr: patch.excludeInactiveHr ?? current.excludeInactiveHr,
    interviewMode: patch.interviewMode ?? current.interviewMode,
    minSalaryK:
      patch.minSalaryK !== undefined && Number.isFinite(patch.minSalaryK)
        ? Math.max(0, Math.round(patch.minSalaryK))
        : current.minSalaryK,
    customGreetingPrompt:
      patch.customGreetingPrompt !== undefined ? String(patch.customGreetingPrompt) : current.customGreetingPrompt,
    updatedAt: new Date().toISOString(),
  };

  const now = new Date();
  const [existing] = await db
    .select({ id: careerDiscoverySettings.id })
    .from(careerDiscoverySettings)
    .where(eq(careerDiscoverySettings.userId, userId))
    .limit(1);

  if (existing) {
    await db
      .update(careerDiscoverySettings)
      .set({
        platforms: next.platforms,
        companyBlacklist: next.companyBlacklist,
        keywordBlacklist: next.keywordBlacklist,
        excludeHeadhunter: next.excludeHeadhunter,
        excludeInactiveHr: next.excludeInactiveHr,
        interviewMode: next.interviewMode,
        minSalaryK: next.minSalaryK,
        customGreetingPrompt: next.customGreetingPrompt,
        updatedAt: now,
      })
      .where(eq(careerDiscoverySettings.id, existing.id));
  } else {
    await db.insert(careerDiscoverySettings).values({
      id: crypto.randomUUID(),
      userId,
      platforms: next.platforms,
      companyBlacklist: next.companyBlacklist,
      keywordBlacklist: next.keywordBlacklist,
      excludeHeadhunter: next.excludeHeadhunter,
      excludeInactiveHr: next.excludeInactiveHr,
      interviewMode: next.interviewMode,
      minSalaryK: next.minSalaryK,
      customGreetingPrompt: next.customGreetingPrompt,
      updatedAt: now,
    });
  }

  return reevaluateDiscoveredJobs(userId, next);
}

async function reevaluateDiscoveredJobs(
  userId: string,
  settings: DiscoverySettingsView,
): Promise<DiscoverySettingsView> {
  const rows = await db
    .select()
    .from(careerDiscoveredJobs)
    .where(eq(careerDiscoveredJobs.userId, userId));
  const now = new Date();
  db.transaction((tx: { update: typeof db.update }) => {
    for (const row of rows as Array<Record<string, unknown>>) {
      const reasons = evaluateDiscoveryFilters(
        {
          company: String(row.company ?? ''),
          title: String(row.title ?? ''),
          salary: String(row.salary ?? ''),
          hrActive: String(row.hrActive ?? ''),
          headhunter: Boolean(row.headhunter),
          jd: String(row.jd ?? ''),
        },
        settings,
        now,
      );
      tx.update(careerDiscoveredJobs)
        .set({ filterReasons: reasons, updatedAt: now })
        .where(eq(careerDiscoveredJobs.id, String(row.id)))
        .run();
    }
  });
  return settings;
}

export async function addCompanyToBlacklist(userId: string, company: string): Promise<DiscoverySettingsView> {
  const clean = company.trim();
  if (!clean) throw Object.assign(new Error('公司名称不能为空'), { status: 400 });
  const current = await getDiscoverySettings(userId);
  return saveDiscoverySettings(userId, {
    companyBlacklist: [...current.companyBlacklist, clean],
  });
}

function toIso(value: unknown): string {
  if (!value) return new Date().toISOString();
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : new Date().toISOString();
  const parsed = new Date(value as string | number);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : new Date().toISOString();
}

export async function listDiscoveredJobs(
  userId: string,
  query?: {
    platform?: string;
    status?: string;
    search?: string;
    includeFiltered?: boolean;
    lensId?: string;
    directionKey?: string;
    quadrant?: string;
    tier?: string;
  },
): Promise<DiscoveryListResponse> {
  await dbReady;
  const [rows, settings, drafts, finals, latestMasterRows, lenses, apps] = await Promise.all([
    db
      .select()
      .from(careerDiscoveredJobs)
      .where(eq(careerDiscoveredJobs.userId, userId))
      .orderBy(desc(careerDiscoveredJobs.matchScore), desc(careerDiscoveredJobs.updatedAt)),
    getDiscoverySettings(userId),
    db
      .select({ id: careerDrafts.id, jobId: careerDrafts.jobId, version: careerDrafts.version })
      .from(careerDrafts)
      .where(eq(careerDrafts.userId, userId))
      .orderBy(desc(careerDrafts.updatedAt)),
    db
      .select({ id: careerFinals.id, jobId: careerFinals.jobId, version: careerFinals.version })
      .from(careerFinals)
      .where(eq(careerFinals.userId, userId))
      .orderBy(desc(careerFinals.version)),
    db
      .select({ revision: careerMasterRevisions.revision })
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    listMatchLenses(userId),
    db
      .select({ id: careerApplications.id, jobId: careerApplications.jobId, status: careerApplications.status })
      .from(careerApplications)
      .where(eq(careerApplications.userId, userId))
      .orderBy(desc(careerApplications.updatedAt)),
  ]);

  const activeLens =
    (query?.lensId ? lenses.find((l) => l.id === query.lensId) : undefined) ??
    lenses.find((l) => l.isDefault) ??
    lenses[0];
  const scoringCtx = await loadScoringContext(userId, {
    lensId: activeLens?.id,
    lens: activeLens,
    settings,
  });

  const masterRevision = Number(latestMasterRows[0]?.revision ?? 0);
  const latestDraftByJob = new Map<string, { id: string; version: number }>();
  for (const d of drafts as Array<{ id: string; jobId: string; version: number }>) {
    if (!latestDraftByJob.has(d.jobId)) {
      latestDraftByJob.set(d.jobId, { id: d.id, version: Number(d.version ?? 1) });
    }
  }
  const latestFinalByJob = new Map<string, { id: string; version: number }>();
  for (const f of finals as Array<{ id: string; jobId: string; version: number }>) {
    if (!latestFinalByJob.has(f.jobId)) {
      latestFinalByJob.set(f.jobId, { id: f.id, version: Number(f.version ?? 1) });
    }
  }
  const latestAppByJob = new Map<string, { id: string; status: string }>();
  for (const a of apps as Array<{ id: string; jobId: string; status: string }>) {
    if (!latestAppByJob.has(a.jobId)) {
      latestAppByJob.set(a.jobId, { id: a.id, status: String(a.status ?? '') });
    }
  }

  const stats: DiscoveryStats = {
    total: 0,
    shortlisted: 0,
    highMatch: 0,
    filtered: 0,
    applied: 0,
    byPlatform: {},
  };

  let staleCount = 0;
  const allViews: DiscoveredJobView[] = (rows as Array<Record<string, unknown>>).map((row) => {
    const platform = String(row.platform ?? 'boss');
    const filterReasons = Array.isArray(row.filterReasons) ? (row.filterReasons as string[]) : [];
    const status = (row.status as DiscoveryJobStatus) ?? 'new';
    const matchScore = Number(row.matchScore ?? 0);
    const linkedJobId = typeof row.linkedJobId === 'string' && row.linkedJobId ? row.linkedJobId : null;
    const matchBreakdown = Array.isArray(row.matchBreakdown) ? (row.matchBreakdown as MatchBreakdownItem[]) : [];
    const scoredMasterRevision = Number(row.scoredMasterRevision ?? 0);
    if (masterRevision > 0 && scoredMasterRevision !== masterRevision) {
      staleCount += 1;
    }
    const unverifiedThresholds = Array.from(
      new Set(
        matchBreakdown.flatMap((item) =>
          (item.signals ?? []).filter((s) => s.status === 'unverified').map((s) => s.label),
        ),
      ),
    );

    stats.total += 1;
    stats.byPlatform[platform] = (stats.byPlatform[platform] ?? 0) + 1;
    if (status === 'shortlisted') stats.shortlisted += 1;
    if (status === 'applied') stats.applied += 1;
    if (matchScore >= 70) stats.highMatch += 1;
    if (filterReasons.length > 0) stats.filtered += 1;

    return {
      id: String(row.id),
      platform,
      platformName: platformDisplayName(platform, settings.platforms),
      externalId: String(row.externalId ?? ''),
      company: String(row.company ?? ''),
      title: String(row.title ?? ''),
      salary: String(row.salary ?? ''),
      city: String(row.city ?? ''),
      experience: String(row.experience ?? ''),
      education: String(row.education ?? ''),
      hrName: String(row.hrName ?? ''),
      hrActive: String(row.hrActive ?? ''),
      headhunter: Boolean(row.headhunter),
      publishTime: String(row.publishTime ?? ''),
      url: String(row.url ?? ''),
      jd: String(row.jd ?? ''),
      requirements: Array.isArray(row.requirements) ? (row.requirements as Requirement[]) : [],
      matchScore,
      fitLevel: (row.fitLevel as DiscoveryFitLevel) ?? 'unknown',
      missingSkills: Array.isArray(row.missingSkills) ? (row.missingSkills as string[]) : [],
      highlights: Array.isArray(row.highlights) ? (row.highlights as string[]) : [],
      matchBreakdown,
      unverifiedThresholds,
      scoredMasterRevision,
      greetingDraft: String(row.greetingDraft ?? ''),
      status,
      filterReasons,
      linkedJobId,
      applicationId: linkedJobId ? (latestAppByJob.get(linkedJobId)?.id ?? null) : null,
      applicationStatus: linkedJobId ? (latestAppByJob.get(linkedJobId)?.status ?? null) : null,
      latestDraftId: linkedJobId ? (latestDraftByJob.get(linkedJobId)?.id ?? null) : null,
      latestDraftVersion: linkedJobId ? (latestDraftByJob.get(linkedJobId)?.version ?? null) : null,
      latestFinalId: linkedJobId ? (latestFinalByJob.get(linkedJobId)?.id ?? null) : null,
      latestFinalVersion: linkedJobId ? (latestFinalByJob.get(linkedJobId)?.version ?? null) : null,
      sourceMeta: row.sourceMeta && typeof row.sourceMeta === 'object' ? (row.sourceMeta as Record<string, unknown>) : {},
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  });

  const { items: evaluatedAll, visualSummary } = evaluateJobsWithLens(allViews, scoringCtx);

  const searchNeedle = (query?.search ?? '').trim().toLowerCase();
  const filtered = evaluatedAll
    .filter((item) => {
      if (query?.platform && query.platform !== 'all' && item.platform !== query.platform) return false;
      if (query?.status && query.status !== 'all' && item.status !== query.status) return false;
      if (query?.includeFiltered === false && item.filterReasons.length > 0) return false;
      if (
        searchNeedle &&
        !`${item.company} ${item.title} ${item.city} ${item.jd}`.toLowerCase().includes(searchNeedle)
      ) {
        return false;
      }
      if (
        query?.directionKey &&
        query.directionKey !== 'all' &&
        item.lensEvaluation?.bestDirectionKey !== query.directionKey
      ) {
        return false;
      }
      if (
        query?.quadrant &&
        query.quadrant !== 'all' &&
        item.lensEvaluation?.quadrant !== query.quadrant
      ) {
        return false;
      }
      if (query?.tier && query.tier !== 'all') {
        const score = item.lensEvaluation?.compositeScore ?? item.matchScore;
        const isFiltered = item.filterReasons.length > 0 || item.status === 'ignored';
        if (query.tier === 'filtered' && !isFiltered) return false;
        if (query.tier === 'priority' && (isFiltered || score < 75)) return false;
        if (query.tier === 'tailorable' && (isFiltered || score < 55 || score >= 75)) return false;
        if (query.tier === 'exploratory' && (isFiltered || score >= 55)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const scoreDiff =
        (b.lensEvaluation?.compositeScore ?? b.matchScore) -
        (a.lensEvaluation?.compositeScore ?? a.matchScore);
      if (scoreDiff !== 0) return scoreDiff;
      return b.matchScore - a.matchScore;
    });

  return {
    items: filtered,
    stats,
    settings,
    masterRevision,
    staleCount,
    activeLensId: activeLens?.id,
    lenses,
    visualSummary,
    careerProfile: scoringCtx.profile,
  };
}

export interface ImportDiscoveredInput {
  format: 'text' | 'json' | 'csv' | 'getjobs_db' | 'single';
  platform?: string;
  text?: string;
  json?: unknown;
  buffer?: Buffer;
  job?: RawDiscoveredJob;
}

export async function readConfirmedYearsOverride(userId: string): Promise<number | null> {
  const [row] = await db
    .select({ careerProfile: careerDiscoverySettings.careerProfile })
    .from(careerDiscoverySettings)
    .where(eq(careerDiscoverySettings.userId, userId))
    .limit(1);
  const profile = row?.careerProfile as Record<string, unknown> | undefined;
  const raw = profile?.yearsExperienceOverride;
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.max(0, Math.min(40, Math.round(n))) : null;
}

const PUA_CHAR_RE = /[\uE000-\uF8FF]/;
const PUA_GLOBAL_RE = /[\uE000-\uF8FF]+/g;
const COLLECTED_TRAILING_SALARY_RE =
  /\s*(?:\d+\s*[-~～]\s*\d+\s*[kKwW万](?:\s*[·•]\s*\d+\s*薪)?|[-~～]+\s*[kKwW万]?(?:\s*[·•]\s*\d*\s*薪)?|[kKwW万]\s*[·•]\s*\d*\s*薪)\s*$/u;

function cleanCollectedSalary(rawSalary?: string): string {
  const s = (rawSalary ?? '').replace(/\s+/g, ' ').trim();
  if (!s || PUA_CHAR_RE.test(s)) return '';
  return s;
}

function cleanCollectedTitle(rawTitle: string, rawSalary?: string): string {
  let title = (rawTitle ?? '').replace(/\s+/g, ' ').trim();
  const salaryTrimmed = (rawSalary ?? '').replace(/\s+/g, ' ').trim();
  if (salaryTrimmed && title.endsWith(salaryTrimmed) && title.length > salaryTrimmed.length) {
    title = title.slice(0, title.length - salaryTrimmed.length).trim();
  }
  if (PUA_CHAR_RE.test(title)) {
    title = title.replace(PUA_GLOBAL_RE, '').replace(/\s+/g, ' ').trim();
  }
  return title.replace(COLLECTED_TRAILING_SALARY_RE, '').replace(/\s+/g, ' ').trim();
}

export async function importDiscoveredJobs(userId: string, input: ImportDiscoveredInput) {
  await dbReady;
  const defaultPlatform = (input.platform || 'boss').trim().toLowerCase();
  let rawJobs: RawDiscoveredJob[] = [];
  let blacklistedCompanies: string[] = [];

  if (input.format === 'text') {
    rawJobs = parsePastedJobsText(input.text ?? '', defaultPlatform);
  } else if (input.format === 'json') {
    const payload = typeof input.json === 'string' ? JSON.parse(input.json) : input.json;
    rawJobs = parseStructuredJobsJson(payload, defaultPlatform);
  } else if (input.format === 'csv') {
    rawJobs = parseCsvJobs(input.text ?? '', defaultPlatform);
  } else if (input.format === 'getjobs_db') {
    if (!input.buffer) throw Object.assign(new Error('请上传 getjobs.db 文件'), { status: 400 });
    const parsed = parseGetJobsSqlite(input.buffer);
    rawJobs = parsed.jobs;
    blacklistedCompanies = parsed.blacklistedCompanies;
  } else if (input.format === 'single') {
    if (input.job) rawJobs = [input.job];
  }

  let settings = await getDiscoverySettings(userId);
  let blacklistedAdded = 0;
  if (blacklistedCompanies.length > 0) {
    const beforeCount = settings.companyBlacklist.length;
    settings = await saveDiscoverySettings(userId, {
      companyBlacklist: [...settings.companyBlacklist, ...blacklistedCompanies],
    });
    blacklistedAdded = Math.max(0, settings.companyBlacklist.length - beforeCount);
  }

  if (rawJobs.length === 0 && blacklistedAdded === 0) {
    throw Object.assign(new Error('没有解析到有效岗位信息，请检查格式或内容'), { status: 400 });
  }

  const [[latestMaster], yearsExperienceOverride] = await Promise.all([
    db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    readConfirmedYearsOverride(userId),
  ]);
  const masterFacts = (latestMaster?.facts as Fact[] | undefined) ?? [];
  const masterRevision = Number(latestMaster?.revision ?? 0);

  const existingRows = await db
    .select()
    .from(careerDiscoveredJobs)
    .where(eq(careerDiscoveredJobs.userId, userId));
  const existingByKey = new Map<string, Record<string, unknown>>();
  for (const row of existingRows as Array<Record<string, unknown>>) {
    existingByKey.set(`${String(row.platform)}::${String(row.externalId)}`, row);
  }

  const now = new Date();
  let imported = 0;
  let updated = 0;
  let filteredCount = 0;
  const touchedIds: string[] = [];

  db.transaction((tx: { update: typeof db.update; insert: typeof db.insert }) => {
    for (const raw of rawJobs) {
      const company = (raw.company || '').trim() || '未标注公司';
      const cleanedTitle = cleanCollectedTitle(raw.title || '', raw.salary);
      const title = cleanedTitle || '未命名岗位';
      const cleanSalary = cleanCollectedSalary(raw.salary);
      const platform = (raw.platform || defaultPlatform).trim().toLowerCase() || 'boss';
      const { externalId, url } = canonicalizeJobKey(platform, raw.url ?? '', raw.externalId, company, title);
      const jd = cleanJdNoise(raw.jd ?? '');
      const requirements = jd ? splitRequirements(jd) : [];

      const key = `${platform}::${externalId}`;
      const prev = existingByKey.get(key);
      const effectiveCompany =
        company === '未标注公司' && prev && String(prev.company ?? '').trim() && String(prev.company) !== '未标注公司'
          ? String(prev.company).trim()
          : company;
      const effectiveTitle =
        title === '未命名岗位' && prev && String(prev.title ?? '').trim() && String(prev.title) !== '未命名岗位'
          ? String(prev.title).trim()
          : title;
      const prevJd = prev ? String(prev.jd ?? '') : '';
      const prevReqs =
        prev && Array.isArray(prev.requirements) ? (prev.requirements as Requirement[]) : [];
      const effectiveJd = jd.length >= prevJd.length ? (jd || prevJd) : prevJd;
      const effectiveRequirements = effectiveJd === jd && requirements.length > 0 ? requirements : prevReqs.length > 0 ? prevReqs : requirements;
      const prevCleanSalary = prev ? cleanCollectedSalary(String(prev.salary ?? '')) : '';
      const effectiveSalary = cleanSalary || prevCleanSalary;

      const score = scoreDiscoveredJob(effectiveJd, effectiveRequirements, masterFacts, {
        yearsExperienceOverride,
      });
      const filterReasons = evaluateDiscoveryFilters(
        {
          company: effectiveCompany,
          title: effectiveTitle,
          salary: effectiveSalary,
          hrActive: raw.hrActive || (prev ? String(prev.hrActive ?? '') : ''),
          headhunter: Boolean(raw.headhunter ?? prev?.headhunter),
          jd: effectiveJd,
        },
        settings,
        now,
      );
      if (filterReasons.length > 0) filteredCount += 1;

      if (prev) {
        const id = String(prev.id);
        const preservedStatus =
          prev.status === 'applied' ||
          prev.status === 'shortlisted' ||
          prev.status === 'imported' ||
          prev.status === 'greeted' ||
          prev.status === 'ignored'
            ? (prev.status as DiscoveryJobStatus)
            : raw.status ?? (prev.status as DiscoveryJobStatus) ?? 'new';
        const mergedSourceMeta: Record<string, unknown> = {
          ...(prev.sourceMeta && typeof prev.sourceMeta === 'object'
            ? (prev.sourceMeta as Record<string, unknown>)
            : {}),
          ...(raw.sourceMeta && typeof raw.sourceMeta === 'object' ? raw.sourceMeta : {}),
        };
        tx.update(careerDiscoveredJobs)
          .set({
            company: effectiveCompany,
            title: effectiveTitle,
            salary: effectiveSalary,
            city: raw.city || String(prev.city ?? ''),
            experience: raw.experience || String(prev.experience ?? ''),
            education: raw.education || String(prev.education ?? ''),
            hrName: raw.hrName || String(prev.hrName ?? ''),
            hrActive: raw.hrActive || String(prev.hrActive ?? ''),
            headhunter: Boolean(raw.headhunter ?? prev.headhunter),
            publishTime: raw.publishTime || String(prev.publishTime ?? ''),
            url: url || String(prev.url ?? ''),
            jd: effectiveJd,
            requirements: effectiveRequirements,
            matchScore: score.matchScore,
            fitLevel: score.fitLevel,
            missingSkills: score.missingSkills,
            highlights: score.highlights,
            matchBreakdown: score.matchBreakdown,
            scoredMasterRevision: masterRevision,
            status: preservedStatus,
            filterReasons,
            sourceMeta: mergedSourceMeta,
            updatedAt: now,
          })
          .where(eq(careerDiscoveredJobs.id, id))
          .run();
        updated += 1;
        touchedIds.push(id);
      } else {
        const id = crypto.randomUUID();
        const record = {
          id,
          userId,
          platform,
          externalId,
          company,
          title,
          salary: effectiveSalary,
          city: raw.city ?? '',
          experience: raw.experience ?? '',
          education: raw.education ?? '',
          hrName: raw.hrName ?? '',
          hrActive: raw.hrActive ?? '',
          headhunter: Boolean(raw.headhunter),
          publishTime: raw.publishTime ?? '',
          url,
          jd: effectiveJd,
          requirements: effectiveRequirements,
          matchScore: score.matchScore,
          fitLevel: score.fitLevel,
          missingSkills: score.missingSkills,
          highlights: score.highlights,
          matchBreakdown: score.matchBreakdown,
          scoredMasterRevision: masterRevision,
          greetingDraft: '',
          status: raw.status ?? 'new',
          filterReasons,
          linkedJobId: null,
          sourceMeta: raw.sourceMeta ?? {},
          createdAt: now,
          updatedAt: now,
        };
        tx.insert(careerDiscoveredJobs).values(record).run();
        existingByKey.set(key, record);
        imported += 1;
        touchedIds.push(id);
      }
    }
  });

  const listing = await listDiscoveredJobs(userId);
  const touchedSet = new Set(touchedIds);
  return {
    imported,
    updated,
    filteredCount,
    blacklistedAdded,
    items: listing.items.filter((i) => touchedSet.has(i.id)),
  };
}

export async function updateDiscoveredJob(
  userId: string,
  id: string,
  patch: Partial<{
    status: DiscoveryJobStatus;
    greetingDraft: string;
    jd: string;
    url: string;
    salary: string;
    city: string;
    experience: string;
    education: string;
    company: string;
    title: string;
    requirements: Requirement[];
  }>,
): Promise<DiscoveredJobView> {
  await dbReady;
  const [existing] = await db
    .select()
    .from(careerDiscoveredJobs)
    .where(and(eq(careerDiscoveredJobs.id, id), eq(careerDiscoveredJobs.userId, userId)))
    .limit(1);
  if (!existing) throw Object.assign(new Error('找不到该发现岗位'), { status: 404 });

  let nextJd = String(existing.jd ?? '');
  let nextRequirements = Array.isArray(existing.requirements) ? (existing.requirements as Requirement[]) : [];
  let needRescore = false;

  if (patch.jd !== undefined) {
    nextJd = cleanJdNoise(patch.jd);
    nextRequirements = splitRequirements(nextJd);
    needRescore = true;
  }
  if (patch.requirements !== undefined) {
    nextRequirements = patch.requirements.map((r) => ({
      id: r.id,
      kind: r.kind === '硬性要求' || r.kind === '加分项' ? r.kind : '职责',
      text: r.text,
      concepts: Array.isArray(r.concepts) && r.concepts.length > 0 ? r.concepts : [...conceptsOf(r.text)],
      manualKind: Boolean(r.manualKind),
    }));
    needRescore = true;
  }

  let scorePatch: Record<string, unknown> = {};
  if (needRescore) {
    const [[latestMaster], yearsExperienceOverride] = await Promise.all([
      db
        .select()
        .from(careerMasterRevisions)
        .where(eq(careerMasterRevisions.userId, userId))
        .orderBy(desc(careerMasterRevisions.revision))
        .limit(1),
      readConfirmedYearsOverride(userId),
    ]);
    const masterFacts = (latestMaster?.facts as Fact[] | undefined) ?? [];
    const masterRevision = Number(latestMaster?.revision ?? 0);
    const score = scoreDiscoveredJob(nextJd, nextRequirements, masterFacts, { yearsExperienceOverride });
    scorePatch = {
      jd: nextJd,
      requirements: nextRequirements,
      matchScore: score.matchScore,
      fitLevel: score.fitLevel,
      missingSkills: score.missingSkills,
      highlights: score.highlights,
      matchBreakdown: score.matchBreakdown,
      scoredMasterRevision: masterRevision,
    };
  }

  const nextSalary =
    patch.salary !== undefined ? cleanCollectedSalary(patch.salary) : String(existing.salary ?? '');
  const nextCompany =
    patch.company !== undefined ? patch.company.trim() || String(existing.company ?? '未标注公司') : String(existing.company ?? '未标注公司');
  const nextTitle =
    patch.title !== undefined
      ? cleanCollectedTitle(patch.title, nextSalary) || String(existing.title ?? '未命名岗位')
      : String(existing.title ?? '未命名岗位');

  const needFilterReeval =
    patch.company !== undefined ||
    patch.title !== undefined ||
    patch.salary !== undefined ||
    patch.jd !== undefined;
  let filterPatch: Record<string, unknown> = {};
  if (needFilterReeval) {
    const settings = await getDiscoverySettings(userId);
    const reasons = evaluateDiscoveryFilters(
      {
        company: nextCompany,
        title: nextTitle,
        salary: nextSalary,
        hrActive: String(existing.hrActive ?? ''),
        headhunter: Boolean(existing.headhunter),
        jd: nextJd,
      },
      settings,
    );
    filterPatch = { filterReasons: reasons };
  }

  const now = new Date();
  await db
    .update(careerDiscoveredJobs)
    .set({
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.greetingDraft !== undefined ? { greetingDraft: patch.greetingDraft } : {}),
      ...(patch.url !== undefined ? { url: canonicalizeJobUrl(patch.url) } : {}),
      ...(patch.salary !== undefined ? { salary: nextSalary } : {}),
      ...(patch.city !== undefined ? { city: patch.city.trim() } : {}),
      ...(patch.experience !== undefined ? { experience: patch.experience.trim() } : {}),
      ...(patch.education !== undefined ? { education: patch.education.trim() } : {}),
      ...(patch.company !== undefined ? { company: nextCompany } : {}),
      ...(patch.title !== undefined ? { title: nextTitle } : {}),
      ...scorePatch,
      ...filterPatch,
      updatedAt: now,
    })
    .where(and(eq(careerDiscoveredJobs.id, id), eq(careerDiscoveredJobs.userId, userId)));

  if (
    (patch.jd !== undefined || patch.requirements !== undefined || patch.company !== undefined || patch.title !== undefined) &&
    typeof existing.linkedJobId === 'string' &&
    existing.linkedJobId
  ) {
    const [linkedJob] = await db
      .select({ id: careerJobs.id, jd: careerJobs.jd, jdRevisions: careerJobs.jdRevisions })
      .from(careerJobs)
      .where(and(eq(careerJobs.id, existing.linkedJobId), eq(careerJobs.userId, userId)))
      .limit(1);
    if (linkedJob) {
      const prevRevs = Array.isArray(linkedJob.jdRevisions)
        ? [...(linkedJob.jdRevisions as Array<{ version: number; jd: string; savedAt: string }>)]
        : [{ version: 1, jd: String(linkedJob.jd ?? ''), savedAt: now.toISOString() }];
      const shouldAppendRev = patch.jd !== undefined && nextJd && nextJd !== String(linkedJob.jd ?? '');
      const nextRevs = shouldAppendRev
        ? [...prevRevs, { version: prevRevs.length + 1, jd: nextJd, savedAt: now.toISOString() }]
        : prevRevs;
      await db
        .update(careerJobs)
        .set({
          ...(patch.company !== undefined ? { company: nextCompany } : {}),
          ...(patch.title !== undefined ? { roleTitle: nextTitle } : {}),
          ...(patch.jd !== undefined && nextJd ? { jd: nextJd, jdRevisions: nextRevs } : {}),
          ...(patch.jd !== undefined || patch.requirements !== undefined ? { requirements: nextRequirements } : {}),
          updatedAt: now,
        })
        .where(and(eq(careerJobs.id, existing.linkedJobId), eq(careerJobs.userId, userId)));
    }
  }

  const listing = await listDiscoveredJobs(userId);
  const found = listing.items.find((i) => i.id === id);
  if (!found) throw Object.assign(new Error('找不到该发现岗位'), { status: 404 });
  return found;
}

/**
 * Re-evaluates match scores and evidence breakdown for all discovered jobs of a user
 * using the latest master revision, strictly preserving user bookmarks/statuses,
 * linked jobs, and application records.
 */
export async function rescoreDiscoveredJobs(
  userId: string,
  options?: { yearsExperienceOverride?: number | null },
): Promise<{ updated: number; masterRevision: number }> {
  await dbReady;
  const [latestMasterRows, jobRows, storedYears] = await Promise.all([
    db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    db
      .select()
      .from(careerDiscoveredJobs)
      .where(eq(careerDiscoveredJobs.userId, userId)),
    options?.yearsExperienceOverride !== undefined
      ? Promise.resolve(options.yearsExperienceOverride)
      : readConfirmedYearsOverride(userId),
  ]);

  const latestMaster = latestMasterRows[0];
  const masterFacts = (latestMaster?.facts as Fact[] | undefined) ?? [];
  const masterRevision = Number(latestMaster?.revision ?? 0);
  if (jobRows.length === 0) {
    return { updated: 0, masterRevision };
  }

  const now = new Date();
  let updated = 0;
  db.transaction((tx: { update: typeof db.update }) => {
    for (const row of jobRows as Array<Record<string, unknown>>) {
      const jd = String(row.jd ?? '');
      const existingReqs = Array.isArray(row.requirements) ? (row.requirements as Requirement[]) : [];
      const requirements = existingReqs.length > 0 ? existingReqs : jd ? splitRequirements(jd) : [];
      const score = scoreDiscoveredJob(jd, requirements, masterFacts, {
        yearsExperienceOverride: storedYears,
      });
      tx.update(careerDiscoveredJobs)
        .set({
          requirements,
          matchScore: score.matchScore,
          fitLevel: score.fitLevel,
          missingSkills: score.missingSkills,
          highlights: score.highlights,
          matchBreakdown: score.matchBreakdown,
          scoredMasterRevision: masterRevision,
          updatedAt: now,
        })
        .where(eq(careerDiscoveredJobs.id, String(row.id)))
        .run();
      updated += 1;
    }
  });

  return { updated, masterRevision };
}

const ALLOWED_DISCOVERY_STATUSES = new Set<DiscoveryJobStatus>([
  'new',
  'shortlisted',
  'imported',
  'greeted',
  'applied',
  'ignored',
]);

export async function batchUpdateDiscoveredJobsStatus(
  userId: string,
  ids: string[],
  status: DiscoveryJobStatus,
): Promise<{ updated: number }> {
  await dbReady;
  if (!ALLOWED_DISCOVERY_STATUSES.has(status)) {
    throw Object.assign(new Error('不支持的岗位状态'), { status: 400 });
  }
  const cleanIds = Array.from(new Set(ids.map((id) => String(id).trim()).filter(Boolean)));
  if (cleanIds.length === 0) {
    return { updated: 0 };
  }
  const now = new Date();
  let updated = 0;
  db.transaction((tx: { update: typeof db.update }) => {
    const res = tx
      .update(careerDiscoveredJobs)
      .set({ status, updatedAt: now })
      .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, cleanIds)))
      .run() as { changes?: number } | undefined;
    updated = Number(res?.changes ?? 0);
  });
  return { updated };
}

export async function deleteDiscoveredJob(userId: string, id: string): Promise<void> {
  await dbReady;
  await db
    .delete(careerDiscoveredJobs)
    .where(and(eq(careerDiscoveredJobs.id, id), eq(careerDiscoveredJobs.userId, userId)));
}

export type BatchDiscoveryInput =
  | { action: 'delete'; ids?: string[]; scope?: 'selected' | 'ignored' | 'filtered' | 'empty_jd' }
  | { action: 'set_status'; ids: string[]; status: DiscoveryJobStatus }
  | { action: 'blacklist_companies'; ids: string[]; removeJobs?: boolean };

function chunkIds(ids: string[], size = 200): string[][] {
  const clean = Array.from(new Set(ids.map((id) => String(id).trim()).filter(Boolean)));
  const out: string[][] = [];
  for (let i = 0; i < clean.length; i += size) {
    out.push(clean.slice(i, i + size));
  }
  return out;
}

/** Applies batch queue adjustments (multi-delete, cleanup by scope, status updates, or company blacklisting). */
export async function batchMutateDiscoveredJobs(
  userId: string,
  input: BatchDiscoveryInput,
): Promise<{ affected: number; blacklistedCompanies?: string[] }> {
  await dbReady;
  const now = new Date();

  if (input.action === 'set_status') {
    if (!ALLOWED_DISCOVERY_STATUSES.has(input.status)) {
      throw Object.assign(new Error('不支持的岗位状态'), { status: 400 });
    }
    const chunks = chunkIds(input.ids);
    if (chunks.length === 0) return { affected: 0 };
    let affected = 0;
    db.transaction((tx: { update: typeof db.update }) => {
      for (const batch of chunks) {
        const res = tx
          .update(careerDiscoveredJobs)
          .set({ status: input.status, updatedAt: now })
          .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, batch)))
          .run() as { changes?: number } | undefined;
        affected += Number(res?.changes ?? 0);
      }
    });
    return { affected };
  }

  if (input.action === 'delete') {
    const scope = input.scope ?? 'selected';
    if (scope === 'selected') {
      const chunks = chunkIds(input.ids ?? []);
      if (chunks.length === 0) return { affected: 0 };
      let affected = 0;
      db.transaction((tx: { delete: typeof db.delete }) => {
        for (const batch of chunks) {
          const res = tx
            .delete(careerDiscoveredJobs)
            .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, batch)))
            .run() as { changes?: number } | undefined;
          affected += Number(res?.changes ?? 0);
        }
      });
      return { affected };
    }

    if (scope === 'ignored') {
      let affected = 0;
      db.transaction((tx: { delete: typeof db.delete }) => {
        const res = tx
          .delete(careerDiscoveredJobs)
          .where(and(eq(careerDiscoveredJobs.userId, userId), eq(careerDiscoveredJobs.status, 'ignored')))
          .run() as { changes?: number } | undefined;
        affected = Number(res?.changes ?? 0);
      });
      return { affected };
    }

    const rows = (await db
      .select({
        id: careerDiscoveredJobs.id,
        jd: careerDiscoveredJobs.jd,
        linkedJobId: careerDiscoveredJobs.linkedJobId,
        filterReasons: careerDiscoveredJobs.filterReasons,
      })
      .from(careerDiscoveredJobs)
      .where(eq(careerDiscoveredJobs.userId, userId))) as Array<{
      id: string;
      jd: string;
      linkedJobId: string | null;
      filterReasons: unknown;
    }>;

    const targetIds = rows
      .filter((r) => {
        if (scope === 'filtered') {
          return Array.isArray(r.filterReasons) && r.filterReasons.length > 0;
        }
        // scope === 'empty_jd'
        const jdText = typeof r.jd === 'string' ? r.jd.trim() : '';
        return jdText.length < 20 && !r.linkedJobId;
      })
      .map((r) => r.id);

    const chunks = chunkIds(targetIds);
    if (chunks.length === 0) return { affected: 0 };
    let affected = 0;
    db.transaction((tx: { delete: typeof db.delete }) => {
      for (const batch of chunks) {
        const res = tx
          .delete(careerDiscoveredJobs)
          .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, batch)))
          .run() as { changes?: number } | undefined;
        affected += Number(res?.changes ?? 0);
      }
    });
    return { affected };
  }

  if (input.action === 'blacklist_companies') {
    const chunks = chunkIds(input.ids);
    if (chunks.length === 0) return { affected: 0, blacklistedCompanies: [] };

    const companiesSet = new Set<string>();
    for (const batch of chunks) {
      const rows = await db
        .select({ company: careerDiscoveredJobs.company })
        .from(careerDiscoveredJobs)
        .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, batch)));
      for (const r of rows) {
        const clean = String(r.company ?? '').trim();
        if (clean && clean !== '未标注公司') {
          companiesSet.add(clean);
        }
      }
    }

    const blacklistedCompanies = Array.from(companiesSet);
    if (blacklistedCompanies.length > 0) {
      const current = await getDiscoverySettings(userId);
      const mergedBlacklist = Array.from(
        new Set([...current.companyBlacklist, ...blacklistedCompanies]),
      );
      await saveDiscoverySettings(userId, { companyBlacklist: mergedBlacklist });
    }

    let affected = 0;
    db.transaction((tx: { delete: typeof db.delete; update: typeof db.update }) => {
      for (const batch of chunks) {
        if (input.removeJobs) {
          const res = tx
            .delete(careerDiscoveredJobs)
            .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, batch)))
            .run() as { changes?: number } | undefined;
          affected += Number(res?.changes ?? 0);
        } else {
          const res = tx
            .update(careerDiscoveredJobs)
            .set({ status: 'ignored', updatedAt: now })
            .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, batch)))
            .run() as { changes?: number } | undefined;
          affected += Number(res?.changes ?? 0);
        }
      }
    });

    return { affected, blacklistedCompanies };
  }

  throw Object.assign(new Error('不支持的批量操作'), { status: 400 });
}

export async function promoteDiscoveredJobToJob(
  userId: string,
  discoveredId: string,
  options: { createDraft?: boolean } = {},
): Promise<{ jobId: string; draftId: string | null; draftNote?: string; item: DiscoveredJobView }> {
  await dbReady;
  const [row] = await db
    .select()
    .from(careerDiscoveredJobs)
    .where(and(eq(careerDiscoveredJobs.id, discoveredId), eq(careerDiscoveredJobs.userId, userId)))
    .limit(1);
  if (!row) throw Object.assign(new Error('找不到该发现岗位'), { status: 404 });

  let jobId = typeof row.linkedJobId === 'string' && row.linkedJobId ? row.linkedJobId : null;
  if (jobId) {
    const [existingJob] = await db
      .select({ id: careerJobs.id })
      .from(careerJobs)
      .where(and(eq(careerJobs.id, jobId), eq(careerJobs.userId, userId)))
      .limit(1);
    if (!existingJob) jobId = null;
  }

  if (!jobId) {
    const jdText = String(row.jd ?? '').trim() || `${row.company} · ${row.title} ${row.salary}`.trim();
    const created = await createJob(userId, {
      company: String(row.company),
      title: String(row.title),
      jd: jdText,
      link: String(row.url ?? ''),
    });
    jobId = created.id;
    const savedReqs = Array.isArray(row.requirements) ? (row.requirements as Requirement[]) : [];
    if (savedReqs.some((r) => r.manualKind)) {
      await db.update(careerJobs).set({ requirements: savedReqs }).where(eq(careerJobs.id, jobId));
    }
  }

  const nextStatus = row.status === 'applied' ? 'applied' : row.status === 'greeted' ? 'greeted' : 'imported';
  await db
    .update(careerDiscoveredJobs)
    .set({ linkedJobId: jobId, status: nextStatus, updatedAt: new Date() })
    .where(eq(careerDiscoveredJobs.id, discoveredId));

  let draftId: string | null = null;
  let draftNote: string | undefined;
  if (options.createDraft) {
    const existingDrafts = await db
      .select({ id: careerDrafts.id, overrides: careerDrafts.overrides })
      .from(careerDrafts)
      .where(and(eq(careerDrafts.jobId, jobId), eq(careerDrafts.userId, userId)))
      .orderBy(desc(careerDrafts.version))
      .limit(1);
    let createdNewDraft = false;
    let currentOverrides: Overrides = {};
    if (existingDrafts[0]) {
      draftId = existingDrafts[0].id;
      currentOverrides =
        existingDrafts[0].overrides && typeof existingDrafts[0].overrides === 'object'
          ? (existingDrafts[0].overrides as Overrides)
          : {};
    } else {
      try {
        const res = await generateDraft(userId, jobId, { pages: 0, allowModel: false });
        draftId = res.draft.id;
        draftNote = res.note;
        createdNewDraft = true;
        currentOverrides = (res.draft.overrides as Overrides | undefined) ?? {};
      } catch (err) {
        draftNote = err instanceof Error ? err.message : '已转入岗位库，请先完善母简历后再生成草稿';
      }
    }

    if (draftId && (createdNewDraft || !currentOverrides.initialContext)) {
      try {
        const preListing = await listDiscoveredJobs(userId);
        const targetItem = preListing.items.find((i) => i.id === discoveredId);
        const evalData = targetItem?.lensEvaluation;
        const bestDirectionKey =
          evalData?.aiReview?.recommendedDirectionKey || evalData?.bestDirectionKey || '';
        const pack = await resolveEffectivePromptPack(
          userId,
          undefined,
          bestDirectionKey || undefined,
        );
        const materialIds =
          evalData?.aiReview?.recommendedMaterialIds?.length
            ? evalData.aiReview.recommendedMaterialIds.slice(0, 3)
            : (evalData?.recommendedMaterials ?? []).slice(0, 3).map((m) => m.id);
        const nextOverrides: Overrides = {
          ...currentOverrides,
          initialContext: {
            directionKey: bestDirectionKey || undefined,
            promptPackId: pack.id,
            materialIds,
            fromDiscoveredJobId: discoveredId,
          },
        };
        await db
          .update(careerDrafts)
          .set({ overrides: nextOverrides, updatedAt: new Date() })
          .where(eq(careerDrafts.id, draftId));
      } catch {
        // Non-fatal: keep draft without initialContext if context resolution fails.
      }
    }
  }

  const listing = await listDiscoveredJobs(userId);
  const item = listing.items.find((i) => i.id === discoveredId)!;
  return { jobId, draftId, draftNote, item };
}

export type DiscoveredApplyStage = 'greeted' | 'platform_resume' | 'attachment_sent';

export async function markDiscoveredJobApplied(
  userId: string,
  discoveredId: string,
  options: {
    notes?: string;
    finalId?: string | null;
    stage?: DiscoveredApplyStage;
    confirmAttachmentSent?: boolean;
  } = {},
): Promise<{ applicationId: string; jobId: string; item: DiscoveredJobView }> {
  await dbReady;
  const promoted = await promoteDiscoveredJobToJob(userId, discoveredId);
  const jobId = promoted.jobId;
  const stage: DiscoveredApplyStage = options.stage ?? 'platform_resume';

  // Never auto-bind the latest final! Only bind when the user explicitly confirmed sending an attachment.
  let finalId: string | null = null;
  if (stage === 'attachment_sent' && options.confirmAttachmentSent === true && options.finalId) {
    const [finalRow] = await db
      .select({ id: careerFinals.id })
      .from(careerFinals)
      .where(and(eq(careerFinals.id, options.finalId), eq(careerFinals.jobId, jobId), eq(careerFinals.userId, userId)))
      .limit(1);
    finalId = finalRow?.id ?? null;
  }

  const [existingApp] = await db
    .select()
    .from(careerApplications)
    .where(and(eq(careerApplications.jobId, jobId), eq(careerApplications.userId, userId)))
    .limit(1);

  const now = new Date();
  const isResumeSent = stage === 'platform_resume' || stage === 'attachment_sent';
  let applicationId: string;
  if (existingApp) {
    applicationId = existingApp.id;
    const curStatus = String(existingApp.status ?? 'pending');
    const nextStatus =
      stage === 'greeted'
        ? curStatus === 'pending'
          ? 'greeted'
          : curStatus
        : stage === 'attachment_sent'
          ? curStatus === 'pending' || curStatus === 'greeted' || curStatus === 'platform_resume' || curStatus === 'applied'
            ? 'attachment_sent'
            : curStatus
          : curStatus === 'pending' || curStatus === 'greeted'
            ? 'platform_resume'
            : curStatus;
    const nextAppliedAt = existingApp.appliedAt ?? (isResumeSent ? now : null);
    await db
      .update(careerApplications)
      .set({
        status: nextStatus,
        appliedAt: nextAppliedAt,
        finalId: finalId ?? existingApp.finalId,
        notes: options.notes !== undefined ? options.notes : existingApp.notes,
        updatedAt: now,
      })
      .where(eq(careerApplications.id, applicationId));
  } else {
    applicationId = crypto.randomUUID();
    const defaultNote = options.notes ?? `来源：${promoted.item.platformName}`;
    await db.insert(careerApplications).values({
      id: applicationId,
      userId,
      jobId,
      finalId,
      status: stage,
      appliedAt: isResumeSent ? now : null,
      notes: defaultNote,
      debrief: { weakPoints: [], missingSkills: [], reflections: '' },
      createdAt: now,
      updatedAt: now,
    });
  }

  const nextDiscoveredStatus: DiscoveryJobStatus =
    stage === 'greeted' ? (promoted.item.status === 'applied' ? 'applied' : 'greeted') : 'applied';
  await db
    .update(careerDiscoveredJobs)
    .set({ status: nextDiscoveredStatus, updatedAt: now })
    .where(eq(careerDiscoveredJobs.id, discoveredId));

  const listing = await listDiscoveredJobs(userId);
  const item = listing.items.find((i) => i.id === discoveredId)!;
  return { applicationId, jobId, item };
}
