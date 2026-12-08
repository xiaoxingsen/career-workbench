import { generateText, type LanguageModel } from 'ai';
import { desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerDiscoverySettings,
  careerMasterRevisions,
  careerReferenceMaterials,
  careerSkillsGrowth,
} from '@/lib/db/schema-career';
import { extractNamedSkills } from '../growth';
import { eligibleFacts } from '../master';
import { listTargetDirections } from '../materials';
import { DE_AI_WRITING_RULES } from '../model';
import type { Fact } from '../types';
import type {
  CareerProfileFactSnapshot,
  CareerProfileStored,
  CareerProfileView,
} from './types';

export function defaultCareerProfileStored(): CareerProfileStored {
  return {
    headline: '',
    primaryDirectionKey: '',
    secondaryDirectionKeys: [],
    preferredCities: [],
    targetSalaryMinK: 0,
    targetSalaryMaxK: 0,
    workModes: [],
    companyStages: [],
    targetIndustries: [],
    coreStrengths: [],
    dealbreakers: [],
    yearsExperienceOverride: null,
    aiSummary: '',
    groundedFactIds: [],
    aiRefinedAt: null,
    updatedAt: null,
  };
}

function cleanStringList(raw: unknown, limit = 16): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((item) => String(item ?? '').trim())
        .filter(Boolean)
        .slice(0, limit),
    ),
  );
}

function cleanInt(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

export function normalizeCareerProfileStored(raw: unknown): CareerProfileStored {
  const defaults = defaultCareerProfileStored();
  if (!raw || typeof raw !== 'object') return defaults;
  const src = raw as Record<string, unknown>;
  const minK = cleanInt(src.targetSalaryMinK, 0);
  const maxK = cleanInt(src.targetSalaryMaxK, 0);
  return {
    headline: typeof src.headline === 'string' ? src.headline.trim().slice(0, 120) : '',
    primaryDirectionKey:
      typeof src.primaryDirectionKey === 'string' ? src.primaryDirectionKey.trim().slice(0, 60) : '',
    secondaryDirectionKeys: cleanStringList(src.secondaryDirectionKeys, 8),
    preferredCities: cleanStringList(src.preferredCities, 10),
    targetSalaryMinK: minK,
    targetSalaryMaxK: maxK > 0 && maxK < minK ? minK : maxK,
    workModes: cleanStringList(src.workModes, 6),
    companyStages: cleanStringList(src.companyStages, 8),
    targetIndustries: cleanStringList(src.targetIndustries, 10),
    coreStrengths: cleanStringList(src.coreStrengths, 8),
    dealbreakers: cleanStringList(src.dealbreakers, 12),
    yearsExperienceOverride:
      src.yearsExperienceOverride !== null &&
      src.yearsExperienceOverride !== undefined &&
      Number.isFinite(Number(src.yearsExperienceOverride))
        ? Math.max(0, Math.min(40, Math.round(Number(src.yearsExperienceOverride))))
        : null,
    aiSummary: typeof src.aiSummary === 'string' ? src.aiSummary.trim().slice(0, 600) : '',
    groundedFactIds: cleanStringList(src.groundedFactIds, 24),
    aiRefinedAt: typeof src.aiRefinedAt === 'string' && src.aiRefinedAt ? src.aiRefinedAt : null,
    updatedAt: typeof src.updatedAt === 'string' && src.updatedAt ? src.updatedAt : null,
  };
}

function isExperienceOrProjectSection(section: string): boolean {
  const s = section.trim().toLowerCase();
  return (
    s === 'experience' ||
    s === 'project' ||
    s.includes('工作经历') ||
    s.includes('实习经历') ||
    s.includes('项目经历')
  );
}

function isExperienceSection(section: string): boolean {
  const s = section.trim().toLowerCase();
  return s === 'experience' || s.includes('工作经历') || s.includes('实习经历');
}

function inferYearsFromFacts(facts: Fact[]): number | null {
  const yearMatches: number[] = [];
  for (const f of facts) {
    if (!isExperienceOrProjectSection(f.section)) continue;
    const text = `${f.group} ${f.text}`;
    const matches = text.match(/20\d{2}/g);
    if (matches) {
      for (const m of matches) {
        const y = Number(m);
        if (y >= 2005 && y <= new Date().getFullYear()) {
          yearMatches.push(y);
        }
      }
    }
  }
  if (yearMatches.length === 0) return null;
  const minYear = Math.min(...yearMatches);
  const span = Math.max(0, new Date().getFullYear() - minYear);
  return span > 0 ? Math.min(30, span) : null;
}

function buildFactSnapshot(
  confirmedFacts: Fact[],
  masterRevision: number,
  directions: Awaited<ReturnType<typeof listTargetDirections>>,
  growthRows: Array<{ skillName: string; status: string }>,
  materialRows: Array<{ positioning: string; pmTracks: unknown; domains: unknown }>,
): CareerProfileFactSnapshot {
  const skillFreq = new Map<string, number>();
  const companies: string[] = [];
  const titles: string[] = [];
  const seenCompany = new Set<string>();
  const seenTitle = new Set<string>();

  for (const fact of confirmedFacts) {
    for (const s of extractNamedSkills(fact.text)) {
      skillFreq.set(s, (skillFreq.get(s) ?? 0) + 1);
    }
    if (isExperienceSection(fact.section) && fact.group) {
      const head = fact.group.split(/[｜|·/]/).map((s) => s.trim()).filter(Boolean);
      if (head[0] && !seenCompany.has(head[0])) {
        seenCompany.add(head[0]);
        companies.push(head[0]);
      }
      if (head[1] && !seenTitle.has(head[1])) {
        seenTitle.add(head[1]);
        titles.push(head[1]);
      }
    }
  }

  const topSkills = Array.from(skillFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([skill]) => skill);

  const learningSkills = Array.from(
    new Set(
      growthRows
        .filter((g) => g.status === 'learning' || g.status === 'recommended')
        .map((g) => g.skillName.trim())
        .filter(Boolean),
    ),
  ).slice(0, 10);

  const activeDirections = directions
    .filter((d) => d.enabled)
    .map((d) => ({
      key: d.key,
      name: d.name,
      keywords: [...d.focusKeywords, ...d.prioritySkills].slice(0, 8),
      confirmed: d.confirmed,
    }));

  const byPositioning: Record<string, number> = {};
  const tagFreq = new Map<string, number>();
  for (const m of materialRows) {
    const pos = m.positioning || 'unassigned';
    byPositioning[pos] = (byPositioning[pos] ?? 0) + 1;
    const tags = [
      ...(Array.isArray(m.pmTracks) ? m.pmTracks : []),
      ...(Array.isArray(m.domains) ? m.domains : []),
    ];
    for (const t of tags) {
      const key = String(t ?? '').trim();
      if (key) tagFreq.set(key, (tagFreq.get(key) ?? 0) + 1);
    }
  }
  const topTags = Array.from(tagFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k]) => k);

  return {
    confirmedFactCount: confirmedFacts.length,
    masterRevision,
    topSkills,
    inferredYears: inferYearsFromFacts(confirmedFacts),
    recentCompanies: companies.slice(0, 5),
    recentTitles: titles.slice(0, 5),
    learningSkills,
    activeDirections,
    materialSummary: {
      totalMaterials: materialRows.length,
      byPositioning,
      topTags,
    },
  };
}

export function resolvePrimaryDirectionKey(stored: CareerProfileStored, directions: Awaited<ReturnType<typeof listTargetDirections>>): string {
  return stored.primaryDirectionKey || (directions.find((d) => d.enabled && d.confirmed) ?? directions.find((d) => d.enabled))?.key || '';
}

export async function getCareerProfile(userId: string): Promise<CareerProfileView> {
  await dbReady;
  const [settingsRows, latestRevRows, directions, growthRows, materialRows] = await Promise.all([
    db
      .select({
        careerProfile: careerDiscoverySettings.careerProfile,
        minSalaryK: careerDiscoverySettings.minSalaryK,
      })
      .from(careerDiscoverySettings)
      .where(eq(careerDiscoverySettings.userId, userId))
      .limit(1),
    db
      .select({ revision: careerMasterRevisions.revision, facts: careerMasterRevisions.facts })
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    listTargetDirections(userId),
    db
      .select({ skillName: careerSkillsGrowth.skillName, status: careerSkillsGrowth.status })
      .from(careerSkillsGrowth)
      .where(eq(careerSkillsGrowth.userId, userId)),
    db
      .select({
        positioning: careerReferenceMaterials.positioning,
        pmTracks: careerReferenceMaterials.pmTracks,
        domains: careerReferenceMaterials.domains,
      })
      .from(careerReferenceMaterials)
      .where(eq(careerReferenceMaterials.userId, userId)),
  ]);

  const rawFacts = (latestRevRows[0]?.facts as Fact[] | undefined) ?? [];
  const confirmedFacts = eligibleFacts(rawFacts, false);
  const masterRevision = latestRevRows[0]?.revision ?? 0;

  const stored = normalizeCareerProfileStored(settingsRows[0]?.careerProfile);
  stored.primaryDirectionKey = resolvePrimaryDirectionKey(stored, directions);
  if (stored.targetSalaryMinK === 0 && typeof settingsRows[0]?.minSalaryK === 'number' && settingsRows[0].minSalaryK > 0) {
    stored.targetSalaryMinK = settingsRows[0].minSalaryK;
  }

  const snapshot = buildFactSnapshot(confirmedFacts, masterRevision, directions, growthRows, materialRows);
  return { stored, snapshot };
}

export async function saveCareerProfile(
  userId: string,
  patch: Partial<CareerProfileStored>,
): Promise<CareerProfileView> {
  await dbReady;
  const current = await getCareerProfile(userId);
  const merged = normalizeCareerProfileStored({
    ...current.stored,
    ...patch,
    updatedAt: new Date().toISOString(),
  });

  const now = new Date();
  const [existing] = await db
    .select({ id: careerDiscoverySettings.id })
    .from(careerDiscoverySettings)
    .where(eq(careerDiscoverySettings.userId, userId))
    .limit(1);

  if (existing) {
    await db
      .update(careerDiscoverySettings)
      .set({ careerProfile: merged, updatedAt: now })
      .where(eq(careerDiscoverySettings.id, existing.id));
  } else {
    await db.insert(careerDiscoverySettings).values({
      id: crypto.randomUUID(),
      userId,
      careerProfile: merged,
      updatedAt: now,
    });
  }

  return getCareerProfile(userId);
}

function buildDeterministicProfileRefinement(
  profile: CareerProfileView,
  confirmedFacts: Fact[],
): {
  headline: string;
  coreStrengths: string[];
  aiSummary: string;
  groundedFactIds: string[];
} {
  const primaryDir =
    profile.snapshot.activeDirections.find((d) => d.key === profile.stored.primaryDirectionKey) ??
    profile.snapshot.activeDirections[0];
  const years = profile.stored.yearsExperienceOverride ?? profile.snapshot.inferredYears;
  const yearsPart = years ? `（${years}年相关经验）` : '';
  const dirTitle = primaryDir?.name ?? profile.snapshot.recentTitles[0] ?? '产品/业务岗位';
  const headline = profile.stored.headline || `${dirTitle}${yearsPart}`;

  const priorityBullets = confirmedFacts
    .filter((f) => isExperienceOrProjectSection(f.section))
    .slice(0, 4);

  const coreStrengths =
    priorityBullets.length > 0
      ? priorityBullets.map((f) => `${f.group ? `[${f.group.split('｜')[0]}] ` : ''}${f.text.slice(0, 60)}`)
      : profile.snapshot.topSkills.slice(0, 4).map((s) => `具备 ${s} 实战落地能力`);

  const skillsText = profile.snapshot.topSkills.slice(0, 6).join('、') || '核心业务落地';
  const cityText =
    profile.stored.preferredCities.length > 0 ? profile.stored.preferredCities.join('/') : '不限城市';
  const salaryText =
    profile.stored.targetSalaryMinK > 0
      ? `${profile.stored.targetSalaryMinK}K${profile.stored.targetSalaryMaxK > profile.stored.targetSalaryMinK ? `-${profile.stored.targetSalaryMaxK}K` : '+'}`
      : '面议';

  const aiSummary = `基于母简历 ${confirmedFacts.length} 条已确认事实：核心能力聚焦 ${skillsText}。当前主打「${dirTitle}」方向，偏好 ${cityText}、期望月薪 ${salaryText}。以上摘要严格源自已确认履历，未混入未内化的外部参考资料。`;

  return {
    headline: headline.slice(0, 120),
    coreStrengths: coreStrengths.slice(0, 6),
    aiSummary: aiSummary.slice(0, 600),
    groundedFactIds: priorityBullets.map((f) => f.id),
  };
}

export async function refineCareerProfileWithAI(
  userId: string,
  model?: LanguageModel,
): Promise<{ profile: CareerProfileView; mode: 'model' | 'local' }> {
  await dbReady;
  const [current, latestRevRows] = await Promise.all([
    getCareerProfile(userId),
    db
      .select({ facts: careerMasterRevisions.facts })
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
  ]);

  const rawFacts = (latestRevRows[0]?.facts as Fact[] | undefined) ?? [];
  const confirmedFacts = eligibleFacts(rawFacts, false);

  if (!model || confirmedFacts.length === 0) {
    const fallback = buildDeterministicProfileRefinement(current, confirmedFacts);
    const saved = await saveCareerProfile(userId, {
      ...fallback,
      aiRefinedAt: new Date().toISOString(),
    });
    return { profile: saved, mode: 'local' };
  }

  const factLines = confirmedFacts
    .slice(0, 28)
    .map((f) => `- [${f.id}] (${f.section}${f.group ? ` / ${f.group}` : ''}): ${f.text}`)
    .join('\n');

  const prompt = [
    '你是一位严谨的职业定位顾问。请仅依据候选人的「已确认母简历事实」与「求职方向/偏好」，提炼一份用于岗位匹配和打招呼的精炼职业画像。',
    '铁律：',
    '1. 严禁虚构或夸大任何母简历未出现过的公司、产品、数字、职级或技能；不得把“参考资料/学习计划”写成已掌握成果。',
    '2. 每条核心优势必须对应 factualIds 中的真实事实 id。',
    `3. 遵循去 AI 味规范：${DE_AI_WRITING_RULES}`,
    '',
    `求职主打方向：${current.snapshot.activeDirections.map((d) => `${d.name}(${d.key})`).join('、') || '未指定'}`,
    `期望城市：${current.stored.preferredCities.join('、') || '未限制'}；期望薪资：${current.stored.targetSalaryMinK}-${current.stored.targetSalaryMaxK || '不限'}K`,
    '',
    '已确认母简历事实清单：',
    factLines,
    '',
    '请严格输出合法 JSON（不要 Markdown 代码块）：',
    '{"headline":"不超过40字的一句话职业定位","coreStrengths":["3到5条短句优势"],"aiSummary":"120字以内客观定位综述","groundedFactIds":["引用的事实id"]}',
  ].join('\n');

  try {
    const res = await generateText({
      model,
      prompt,
      temperature: 0.2,
    });
    const cleaned = res.text
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '');
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const validIds = new Set(confirmedFacts.map((f) => f.id));
    const grounded = Array.isArray(parsed.groundedFactIds)
      ? parsed.groundedFactIds.map(String).filter((id) => validIds.has(id))
      : [];
    const fallback = buildDeterministicProfileRefinement(current, confirmedFacts);
    const saved = await saveCareerProfile(userId, {
      headline:
        typeof parsed.headline === 'string' && parsed.headline.trim()
          ? parsed.headline.trim().slice(0, 120)
          : fallback.headline,
      coreStrengths:
        Array.isArray(parsed.coreStrengths) && parsed.coreStrengths.length > 0
          ? parsed.coreStrengths.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
          : fallback.coreStrengths,
      aiSummary:
        typeof parsed.aiSummary === 'string' && parsed.aiSummary.trim()
          ? parsed.aiSummary.trim().slice(0, 600)
          : fallback.aiSummary,
      groundedFactIds: grounded.length > 0 ? grounded : fallback.groundedFactIds,
      aiRefinedAt: new Date().toISOString(),
    });
    return { profile: saved, mode: 'model' };
  } catch {
    const fallback = buildDeterministicProfileRefinement(current, confirmedFacts);
    const saved = await saveCareerProfile(userId, {
      ...fallback,
      aiRefinedAt: new Date().toISOString(),
    });
    return { profile: saved, mode: 'local' };
  }
}
