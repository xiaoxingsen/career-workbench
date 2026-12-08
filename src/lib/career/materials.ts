import { generateText, type LanguageModel } from 'ai';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerDiscoveredJobs,
  careerDiscoverySettings,
  careerJobs,
  careerMasterRevisions,
  careerReferenceMaterials,
  careerTargetDirections,
} from '@/lib/db/schema-career';
import { parseDocx } from './docx';
import { parsePptxText, parseXlsxText } from './office-extract';
import { applySkillToDrafts, extractNamedSkills, importLearnedSkill, upsertSkillGrowth } from './growth';
import { conceptsOf } from './lexicon';
import {
  BUILTIN_DIRECTION_PRESETS,
  getDirectionEvidenceGuide,
  MATERIAL_POSITIONING_META,
  ROLE_PACK_PRESETS,
  type GroupMaterialRecommendation,
  type MaterialBindingCandidate,
  type MaterialBindingStrictness,
  type MaterialPositioning,
  type MaterialRecommendation,
  type MaterialsListResponse,
  type MaterialStatus,
  type RecommendMasterMaterialsResponse,
  type ReferenceMaterialView,
  type RolePackKey,
  type TargetDirectionView,
} from './materials-types';
import { normalize, similarity } from './text';
import type { Fact, Requirement } from './types';

export * from './materials-types';

const VALID_STATUSES = new Set<MaterialStatus>(['pool', 'shortlisted', 'learning', 'internalized', 'archived']);
const VALID_POSITIONINGS = new Set<MaterialPositioning>([
  'unassigned',
  'portfolio_case',
  'domain_study',
  'verified_work',
]);

function cleanStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const val = typeof entry === 'string' ? entry.trim() : '';
    const key = val.toLowerCase();
    if (!val || seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

function toIsoString(raw: unknown): string {
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === 'number') return new Date(raw * 1000).toISOString();
  if (typeof raw === 'string' && raw) return raw;
  return new Date(0).toISOString();
}

function rowToDirection(row: Record<string, unknown>): TargetDirectionView {
  return {
    id: String(row.id),
    key: String(row.key),
    name: String(row.name),
    builtin: Boolean(row.builtin),
    enabled: Boolean(row.enabled),
    confirmed: Boolean(row.confirmed),
    focusKeywords: cleanStringList(row.focusKeywords),
    prioritySkills: cleanStringList(row.prioritySkills),
    pitchHint: String(row.pitchHint ?? ''),
    evidenceGuide: getDirectionEvidenceGuide(String(row.key ?? '')) || undefined,
    sortOrder: Number(row.sortOrder ?? 0),
    updatedAt: toIsoString(row.updatedAt),
  };
}

function rowToMaterial(row: Record<string, unknown>): ReferenceMaterialView {
  const statusRaw = String(row.status ?? 'pool') as MaterialStatus;
  const posRaw = String(row.positioning ?? 'unassigned') as MaterialPositioning;
  const legacyFactId = String(row.linkedFactId ?? '').trim();
  const rawFactIds = cleanStringList(row.linkedFactIds);
  const linkedFactIds =
    legacyFactId && !rawFactIds.includes(legacyFactId) ? [legacyFactId, ...rawFactIds] : rawFactIds;
  return {
    id: String(row.id),
    externalId: String(row.externalId ?? ''),
    sourceGroup: String(row.sourceGroup ?? ''),
    category: String(row.category ?? ''),
    title: String(row.title ?? ''),
    summary: String(row.summary ?? ''),
    org: String(row.org ?? ''),
    materialDate: String(row.materialDate ?? ''),
    pmTracks: cleanStringList(row.pmTracks),
    domains: cleanStringList(row.domains),
    valueScore: Number(row.valueScore ?? 50),
    relPath: String(row.relPath ?? ''),
    contentSnippet: String(row.contentSnippet ?? ''),
    status: VALID_STATUSES.has(statusRaw) ? statusRaw : 'pool',
    learningNotes: String(row.learningNotes ?? ''),
    positioning: VALID_POSITIONINGS.has(posRaw) ? posRaw : 'unassigned',
    linkedSkillId: row.linkedSkillId ? String(row.linkedSkillId) : null,
    linkedFactId: legacyFactId,
    linkedGroups: cleanStringList(row.linkedGroups),
    linkedFactIds,
    updatedAt: toIsoString(row.updatedAt),
  };
}

/** Ensures built-in 5 PM direction presets exist for this user on first access. */
export async function listTargetDirections(userId: string): Promise<TargetDirectionView[]> {
  await dbReady;
  const existing = (await db
    .select()
    .from(careerTargetDirections)
    .where(eq(careerTargetDirections.userId, userId))
    .orderBy(asc(careerTargetDirections.sortOrder), asc(careerTargetDirections.createdAt))) as Array<
    Record<string, unknown>
  >;

  if (existing.length > 0) {
    return existing.map(rowToDirection);
  }

  const now = new Date();
  db.transaction((tx: { insert: typeof db.insert; update: typeof db.update }) => {
    for (const preset of BUILTIN_DIRECTION_PRESETS) {
      tx.insert(careerTargetDirections)
        .values({
          id: crypto.randomUUID(),
          userId,
          key: preset.key,
          name: preset.name,
          builtin: true,
          enabled: true,
          confirmed: preset.key === 'ai_pm',
          focusKeywords: preset.focusKeywords,
          prioritySkills: preset.prioritySkills,
          pitchHint: preset.pitchHint,
          sortOrder: preset.sortOrder,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  });

  const seeded = (await db
    .select()
    .from(careerTargetDirections)
    .where(eq(careerTargetDirections.userId, userId))
    .orderBy(asc(careerTargetDirections.sortOrder), asc(careerTargetDirections.createdAt))) as Array<
    Record<string, unknown>
  >;
  return seeded.map(rowToDirection);
}

export async function upsertTargetDirection(
  userId: string,
  input: {
    id?: string;
    name?: string;
    enabled?: boolean;
    confirmed?: boolean;
    focusKeywords?: string[];
    prioritySkills?: string[];
    pitchHint?: string;
    sortOrder?: number;
  },
): Promise<TargetDirectionView> {
  const existingList = await listTargetDirections(userId);
  const now = new Date();

  if (input.id) {
    const found = existingList.find((d) => d.id === input.id);
    if (!found) throw Object.assign(new Error('找不到指定的求职目标方向'), { status: 404 });

    const nextName = input.name !== undefined ? input.name.trim() : found.name;
    if (!nextName) throw Object.assign(new Error('方向名称不能为空'), { status: 400 });

    await db
      .update(careerTargetDirections)
      .set({
        name: nextName,
        enabled: input.enabled ?? found.enabled,
        confirmed: input.confirmed ?? found.confirmed,
        focusKeywords: input.focusKeywords !== undefined ? cleanStringList(input.focusKeywords) : found.focusKeywords,
        prioritySkills:
          input.prioritySkills !== undefined ? cleanStringList(input.prioritySkills) : found.prioritySkills,
        pitchHint: input.pitchHint !== undefined ? input.pitchHint.trim() : found.pitchHint,
        sortOrder: input.sortOrder !== undefined ? Number(input.sortOrder) : found.sortOrder,
        updatedAt: now,
      })
      .where(and(eq(careerTargetDirections.id, found.id), eq(careerTargetDirections.userId, userId)));

    const refreshed = await listTargetDirections(userId);
    return refreshed.find((d) => d.id === found.id)!;
  }

  const name = (input.name ?? '').trim();
  if (!name) throw Object.assign(new Error('请填写自定义求职方向名称'), { status: 400 });
  if (existingList.some((d) => normalize(d.name) === normalize(name))) {
    throw Object.assign(new Error(`已存在同名求职方向「${name}」`), { status: 409 });
  }

  const id = crypto.randomUUID();
  const key = `custom_${id.slice(0, 8)}`;
  const maxOrder = existingList.reduce((max, item) => Math.max(max, item.sortOrder), 0);

  await db.insert(careerTargetDirections).values({
    id,
    userId,
    key,
    name,
    builtin: false,
    enabled: input.enabled ?? true,
    confirmed: input.confirmed ?? true,
    focusKeywords: cleanStringList(input.focusKeywords),
    prioritySkills: cleanStringList(input.prioritySkills),
    pitchHint: (input.pitchHint ?? '').trim(),
    sortOrder: input.sortOrder ?? maxOrder + 1,
    createdAt: now,
    updatedAt: now,
  });

  const refreshed = await listTargetDirections(userId);
  return refreshed.find((d) => d.id === id)!;
}

export function userMaterialsDir(): string {
  const dir = join(dirname(process.env.SQLITE_PATH || './data/jade.db'), 'career-materials');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveMaterialLocalPath(relPath: string): string | null {
  const trimmed = relPath.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return null;
  const slashNormalized = trimmed.replace(/\\/g, '/');
  if (slashNormalized.startsWith('career-materials/')) {
    const portable = join(dirname(process.env.SQLITE_PATH || './data/jade.db'), slashNormalized);
    if (existsSync(portable)) return portable;
  }
  const abs = isAbsolute(trimmed) ? trimmed : resolvePath(process.cwd(), trimmed);
  if (existsSync(abs)) return abs;
  return null;
}

export async function applyRolePackDirections(
  userId: string,
  rolePackKey: RolePackKey,
  options: { disableOthers?: boolean } = {},
): Promise<{ packKey: RolePackKey; packLabel: string; directions: TargetDirectionView[] }> {
  const pack = ROLE_PACK_PRESETS.find((p) => p.key === rolePackKey);
  if (!pack) {
    throw Object.assign(new Error(`未知的岗位大类模板：${rolePackKey}`), { status: 400 });
  }
  const existing = await listTargetDirections(userId);
  const packKeys = new Set(pack.directions.map((d) => d.key));
  const now = new Date();
  let primaryKey = pack.directions[0]?.key ?? '';

  db.transaction((tx: { insert: typeof db.insert; update: typeof db.update }) => {
    for (let i = 0; i < pack.directions.length; i += 1) {
      const preset = pack.directions[i];
      const match = existing.find(
        (d) => d.key === preset.key || normalize(d.name) === normalize(preset.name),
      );
      const isPrimary = i === 0;
      if (match) {
        if (isPrimary) primaryKey = match.key;
        tx.update(careerTargetDirections)
          .set({
            enabled: true,
            confirmed: isPrimary,
            focusKeywords: preset.focusKeywords,
            prioritySkills: preset.prioritySkills,
            pitchHint: preset.pitchHint,
            sortOrder: preset.sortOrder,
            updatedAt: now,
          })
          .where(and(eq(careerTargetDirections.id, match.id), eq(careerTargetDirections.userId, userId)))
          .run();
      } else {
        tx.insert(careerTargetDirections)
          .values({
            id: crypto.randomUUID(),
            userId,
            key: preset.key,
            name: preset.name,
            builtin: rolePackKey === 'pm',
            enabled: true,
            confirmed: isPrimary,
            focusKeywords: preset.focusKeywords,
            prioritySkills: preset.prioritySkills,
            pitchHint: preset.pitchHint,
            sortOrder: preset.sortOrder,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
    }

    if (options.disableOthers !== false) {
      for (const dir of existing) {
        const belongs = packKeys.has(dir.key) || pack.directions.some((p) => normalize(p.name) === normalize(dir.name));
        if (!belongs && dir.enabled) {
          tx.update(careerTargetDirections)
            .set({ enabled: false, confirmed: false, updatedAt: now })
            .where(and(eq(careerTargetDirections.id, dir.id), eq(careerTargetDirections.userId, userId)))
            .run();
        }
      }
    }
  });

  if (primaryKey) {
    const [settings] = (await db
      .select({ id: careerDiscoverySettings.id, careerProfile: careerDiscoverySettings.careerProfile })
      .from(careerDiscoverySettings)
      .where(eq(careerDiscoverySettings.userId, userId))
      .limit(1)) as Array<{ id: string; careerProfile: unknown }>;
    if (settings) {
      const prevProfile =
        settings.careerProfile && typeof settings.careerProfile === 'object'
          ? (settings.careerProfile as Record<string, unknown>)
          : {};
      await db
        .update(careerDiscoverySettings)
        .set({
          careerProfile: { ...prevProfile, primaryDirectionKey: primaryKey },
          updatedAt: now,
        })
        .where(eq(careerDiscoverySettings.id, settings.id));
    }
  }

  return {
    packKey: pack.key,
    packLabel: pack.label,
    directions: await listTargetDirections(userId),
  };
}

export async function autoDeriveDirectionsFromMaster(userId: string): Promise<{
  derived: TargetDirectionView[];
  allDirections: TargetDirectionView[];
  summary: string;
}> {
  await dbReady;
  const [masterRow] = (await db
    .select()
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(desc(careerMasterRevisions.revision))
    .limit(1)) as Array<{ facts: unknown }>;

  const allFacts = Array.isArray(masterRow?.facts) ? (masterRow.facts as Fact[]) : [];
  const activeFacts = allFacts.filter((f) => f && !f.archived && typeof f.text === 'string' && f.text.trim());
  if (activeFacts.length === 0) {
    throw Object.assign(new Error('请先上传或录入简历底稿，再自动识别求职方向'), { status: 400 });
  }

  const fullText = activeFacts.map((f) => f.text).join('\n');
  const fullNorm = normalize(fullText);
  const resumeConcepts = new Set(conceptsOf(fullText));
  const resumeSkills = extractNamedSkills(fullText).slice(0, 14);

  const roleCandidates: string[] = [];
  const roleRe =
    /([A-Za-z0-9\u4e00-\u9fff/+]{2,14}(?:产品经理|研发工程师|开发工程师|算法工程师|架构师|产品运营|数据分析师|商业分析师|数据工程师|测试工程师|项目经理|PM|解决方案顾问))/g;
  for (const f of activeFacts) {
    if (f.entry?.title) roleCandidates.push(f.entry.title.trim());
    if (f.section === '求职意向' || f.section === '个人简介' || f.kind === 'header') {
      for (const m of f.text.matchAll(roleRe)) {
        const clean = m[1].trim();
        if (clean.length >= 2 && clean.length <= 24) roleCandidates.push(clean);
      }
    }
  }

  const allPresets = ROLE_PACK_PRESETS.flatMap((p) => p.directions);
  const scoredPresets = allPresets
    .map((preset) => {
      let score = 0;
      const pNameNorm = normalize(preset.name);
      for (const rc of roleCandidates) {
        const rcNorm = normalize(rc);
        if (!rcNorm) continue;
        if (pNameNorm.includes(rcNorm) || rcNorm.includes(pNameNorm)) score += 32;
        else if (similarity(rcNorm, pNameNorm) > 0.35) score += 18;
      }
      for (const kw of preset.focusKeywords) {
        const kNorm = normalize(kw);
        if (kNorm.length >= 2 && fullNorm.includes(kNorm)) score += 9;
      }
      for (const sk of preset.prioritySkills) {
        for (const c of conceptsOf(sk)) {
          if (resumeConcepts.has(c)) score += 5;
        }
      }
      return { preset, score };
    })
    .sort((a, b) => b.score - a.score);

  const pickedPresets = scoredPresets.filter((item) => item.score >= 16).slice(0, 3);
  const existing = await listTargetDirections(userId);
  const now = new Date();
  const derivedIds: string[] = [];
  let primaryKey = '';

  if (pickedPresets.length > 0) {
    db.transaction((tx: { insert: typeof db.insert; update: typeof db.update }) => {
      pickedPresets.forEach(({ preset }, idx) => {
        const mergedKw = cleanStringList([...preset.focusKeywords, ...resumeSkills.slice(0, 6)]).slice(0, 14);
        const match = existing.find(
          (d) => d.key === preset.key || normalize(d.name) === normalize(preset.name),
        );
        const isPrimary = idx === 0;
        if (match) {
          if (isPrimary) primaryKey = match.key;
          derivedIds.push(match.id);
          tx.update(careerTargetDirections)
            .set({
              enabled: true,
              confirmed: isPrimary,
              focusKeywords: mergedKw,
              prioritySkills: preset.prioritySkills,
              pitchHint: preset.pitchHint,
              updatedAt: now,
            })
            .where(and(eq(careerTargetDirections.id, match.id), eq(careerTargetDirections.userId, userId)))
            .run();
        } else {
          const newId = crypto.randomUUID();
          if (isPrimary) primaryKey = preset.key;
          derivedIds.push(newId);
          tx.insert(careerTargetDirections)
            .values({
              id: newId,
              userId,
              key: preset.key,
              name: preset.name,
              builtin: false,
              enabled: true,
              confirmed: isPrimary,
              focusKeywords: mergedKw,
              prioritySkills: preset.prioritySkills,
              pitchHint: preset.pitchHint,
              sortOrder: preset.sortOrder,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }
      });
    });
  } else {
    const customName = roleCandidates[0] || '目标求职方向（基于简历识别）';
    const kw = cleanStringList([...resumeSkills, ...resumeConcepts]).slice(0, 12);
    const created = await upsertTargetDirection(userId, {
      name: customName,
      enabled: true,
      confirmed: true,
      focusKeywords: kw.length > 0 ? kw : ['核心项目', '交付落地', '数据分析'],
      prioritySkills: resumeSkills.slice(0, 4),
      pitchHint: '围绕简历核心项目背景与真实可验证结果做精准表达',
    });
    derivedIds.push(created.id);
    primaryKey = created.key;
  }

  if (primaryKey) {
    const [settings] = (await db
      .select({ id: careerDiscoverySettings.id, careerProfile: careerDiscoverySettings.careerProfile })
      .from(careerDiscoverySettings)
      .where(eq(careerDiscoverySettings.userId, userId))
      .limit(1)) as Array<{ id: string; careerProfile: unknown }>;
    if (settings) {
      const prevProfile =
        settings.careerProfile && typeof settings.careerProfile === 'object'
          ? (settings.careerProfile as Record<string, unknown>)
          : {};
      await db
        .update(careerDiscoverySettings)
        .set({
          careerProfile: { ...prevProfile, primaryDirectionKey: primaryKey },
          updatedAt: now,
        })
        .where(eq(careerDiscoverySettings.id, settings.id));
    }
  }

  const allDirections = await listTargetDirections(userId);
  const derived = allDirections.filter((d) => derivedIds.includes(d.id));
  return {
    derived,
    allDirections,
    summary: `已从简历底稿识别并激活 ${derived.map((d) => d.name).join('、')}`,
  };
}

export async function deleteTargetDirection(userId: string, id: string): Promise<void> {
  await dbReady;
  const [found] = (await db
    .select()
    .from(careerTargetDirections)
    .where(and(eq(careerTargetDirections.id, id), eq(careerTargetDirections.userId, userId)))
    .limit(1)) as Array<Record<string, unknown>>;

  if (!found) throw Object.assign(new Error('找不到指定的求职目标方向'), { status: 404 });
  if (found.builtin) {
    throw Object.assign(new Error('内置预设方向不支持删除，可取消启用'), { status: 400 });
  }

  await db
    .delete(careerTargetDirections)
    .where(and(eq(careerTargetDirections.id, id), eq(careerTargetDirections.userId, userId)));
}

export interface RawMaterialInput {
  id?: string;
  externalId?: string;
  source_group?: string;
  sourceGroup?: string;
  category?: string;
  title?: string;
  summary?: string;
  org?: string;
  date?: string;
  materialDate?: string;
  pm_tracks?: string[];
  pmTracks?: string[];
  domains?: string[];
  value_score?: number;
  valueScore?: number;
  rel_path?: string;
  relPath?: string;
  contentSnippet?: string;
  positioning?: MaterialPositioning | string;
  status?: MaterialStatus | string;
}

function normalizeRawMaterial(raw: RawMaterialInput) {
  const title = String(raw.title ?? '').trim();
  const externalId = String(raw.externalId ?? raw.id ?? '').trim();
  const sourceGroup = String(raw.sourceGroup ?? raw.source_group ?? '自定义导入').trim();
  const category = String(raw.category ?? '').trim();
  const summary = String(raw.summary ?? '').trim();
  const org = String(raw.org ?? '').trim();
  const materialDate = String(raw.materialDate ?? raw.date ?? '').trim();
  const pmTracks = cleanStringList(raw.pmTracks ?? raw.pm_tracks);
  const domains = cleanStringList(raw.domains);
  const valueRaw = Number(raw.valueScore ?? raw.value_score ?? 60);
  const valueScore = Number.isFinite(valueRaw) ? Math.max(0, Math.min(100, Math.round(valueRaw))) : 60;
  const relPath = String(raw.relPath ?? raw.rel_path ?? '').trim();
  const contentSnippet = String(raw.contentSnippet ?? '').trim();
  const posRaw = String(raw.positioning ?? '').trim() as MaterialPositioning;
  const positioning: MaterialPositioning = VALID_POSITIONINGS.has(posRaw) ? posRaw : 'unassigned';
  const statusRaw = String(raw.status ?? '').trim() as MaterialStatus;
  const status: MaterialStatus = statusRaw === 'shortlisted' ? 'shortlisted' : 'pool';
  return {
    externalId,
    sourceGroup,
    category,
    title,
    summary,
    org,
    materialDate,
    pmTracks: pmTracks.length > 0 ? pmTracks : ['通用产品方法论'],
    domains,
    valueScore,
    relPath,
    contentSnippet,
    positioning,
    status,
  };
}

function inferBaseDirFromIndexFile(indexFilePath: string, sampleItems: RawMaterialInput[]): string {
  const startDir = dirname(resolvePath(indexFilePath));
  const samples = sampleItems
    .slice(0, 20)
    .map((item) => String(item.relPath ?? item.rel_path ?? '').trim().replace(/^["']|["']$/g, ''))
    .filter((p) => Boolean(p) && !isAbsolute(p));

  let current = startDir;
  for (let depth = 0; depth <= 5; depth++) {
    for (const rel of samples) {
      if (existsSync(resolvePath(current, rel))) {
        return current;
      }
    }
    const parent = dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  return startDir;
}

/** Imports company/industry reference materials into the isolated pool without modifying any master resume facts. */
export async function importReferenceMaterials(
  userId: string,
  input: { items?: RawMaterialInput[]; filePath?: string },
): Promise<{ imported: number; updated: number; skipped: number; total: number; inferredBaseDir?: string | null }> {
  await dbReady;
  let rawItems: RawMaterialInput[] = [];
  let inferredBaseDir: string | null = null;

  if (Array.isArray(input.items) && input.items.length > 0) {
    rawItems = input.items;
  } else if (input.filePath && input.filePath.trim()) {
    const resolved = input.filePath.trim().replace(/^["']|["']$/g, '');
    if (!existsSync(resolved)) {
      throw Object.assign(new Error(`找不到文件：${resolved}`), { status: 400 });
    }
    if (!/\.json$/i.test(resolved)) {
      throw Object.assign(new Error('仅支持导入 .json 格式的素材索引文件'), { status: 400 });
    }
    const parsed = JSON.parse(readFileSync(resolved, 'utf8')) as unknown;
    if (Array.isArray(parsed)) {
      rawItems = parsed as RawMaterialInput[];
    } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)) {
      rawItems = (parsed as { items: RawMaterialInput[] }).items;
    } else {
      throw Object.assign(new Error('JSON 格式不支持：需要数组或 { items: [...] } 结构'), { status: 400 });
    }
    inferredBaseDir = inferBaseDirFromIndexFile(resolved, rawItems);
  } else {
    throw Object.assign(new Error('请提供待导入的素材数组或本地 JSON 索引文件路径'), { status: 400 });
  }

  const existing = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;

  const byExternal = new Map<string, Record<string, unknown>>();
  const byTitle = new Map<string, Record<string, unknown>>();
  for (const row of existing) {
    const ext = String(row.externalId ?? '').trim();
    if (ext) byExternal.set(ext, row);
    const tKey = normalize(String(row.title ?? ''));
    if (tKey) byTitle.set(tKey, row);
  }

  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const now = new Date();
  const seenBatch = new Set<string>();

  // Pre-stage portable copies for relative .md/.txt files referenced in JSON index (outside SQLite sync transaction)
  const portableRelMap = new Map<string, string>();
  if (inferredBaseDir) {
    const destDir = userMaterialsDir();
    for (const raw of rawItems) {
      const rawRel = String(raw.relPath ?? raw.rel_path ?? '').trim().replace(/^["']|["']$/g, '');
      if (!rawRel || isAbsolute(rawRel) || rawRel.replace(/\\/g, '/').startsWith('career-materials/')) {
        continue;
      }
      if (!/\.(md|markdown|txt)$/i.test(rawRel) || portableRelMap.has(rawRel)) {
        continue;
      }
      const srcAbs = resolvePath(inferredBaseDir, rawRel);
      if (!existsSync(srcAbs)) continue;
      try {
        const text = readFileSync(srcAbs, 'utf8');
        if (!text.trim()) continue;
        const rawTitle = String(raw.title ?? '').trim() || basename(rawRel, extname(rawRel));
        const safeSlug =
          rawTitle
            .replace(/[^\u4e00-\u9fffA-Za-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 32) || 'material';
        const hash8 = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8);
        const fileName = `idx-${safeSlug}-${hash8}.md`;
        writeFileSync(join(destDir, fileName), text, 'utf8');
        portableRelMap.set(rawRel, `career-materials/${fileName}`);
      } catch {
        // Keep original relPath on read/write error
      }
    }
  }

  const CHUNK_SIZE = 400;
  for (let start = 0; start < rawItems.length; start += CHUNK_SIZE) {
    const chunk = rawItems.slice(start, start + CHUNK_SIZE);
    db.transaction((tx: { insert: typeof db.insert; update: typeof db.update }) => {
      for (const raw of chunk) {
        const norm = normalizeRawMaterial(raw);
        if (!norm.title) {
          skipped += 1;
          continue;
        }
        const effectiveRelPath = portableRelMap.get(norm.relPath) ?? norm.relPath;
        const dedupKey = norm.externalId || normalize(norm.title);
        if (seenBatch.has(dedupKey)) {
          skipped += 1;
          continue;
        }
        seenBatch.add(dedupKey);

        const match =
          (norm.externalId ? byExternal.get(norm.externalId) : undefined) ?? byTitle.get(normalize(norm.title));

        if (match) {
          if (String(match.status) === 'pool') {
            const existingPos = String(match.positioning ?? 'unassigned') as MaterialPositioning;
            const nextPos =
              existingPos === 'unassigned' && norm.positioning !== 'unassigned' ? norm.positioning : existingPos;
            tx.update(careerReferenceMaterials)
              .set({
                sourceGroup: norm.sourceGroup,
                category: norm.category,
                summary: norm.summary || String(match.summary ?? ''),
                org: norm.org || String(match.org ?? ''),
                materialDate: norm.materialDate || String(match.materialDate ?? ''),
                pmTracks: norm.pmTracks,
                domains: norm.domains,
                valueScore: norm.valueScore,
                relPath: effectiveRelPath || String(match.relPath ?? ''),
                contentSnippet: norm.contentSnippet || String(match.contentSnippet ?? ''),
                positioning: nextPos,
                status: norm.status,
                updatedAt: now,
              })
              .where(eq(careerReferenceMaterials.id, String(match.id)))
              .run();
            updated += 1;
          } else {
            skipped += 1;
          }
          continue;
        }

        const newId = crypto.randomUUID();
        tx.insert(careerReferenceMaterials)
          .values({
            id: newId,
            userId,
            externalId: norm.externalId,
            sourceGroup: norm.sourceGroup,
            category: norm.category,
            title: norm.title,
            summary: norm.summary,
            org: norm.org,
            materialDate: norm.materialDate,
            pmTracks: norm.pmTracks,
            domains: norm.domains,
            valueScore: norm.valueScore,
            relPath: effectiveRelPath,
            contentSnippet: norm.contentSnippet,
            status: norm.status,
            learningNotes: '',
            positioning: norm.positioning,
            linkedSkillId: null,
            linkedFactId: '',
            createdAt: now,
            updatedAt: now,
          })
          .run();
        imported += 1;
      }
    });
  }

  return {
    imported,
    updated,
    skipped,
    total: existing.length + imported,
    ...(inferredBaseDir ? { inferredBaseDir } : {}),
  };
}

export async function getReferenceMaterialById(
  userId: string,
  id: string,
): Promise<ReferenceMaterialView | null> {
  await dbReady;
  const [row] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(and(eq(careerReferenceMaterials.id, id), eq(careerReferenceMaterials.userId, userId)))
    .limit(1)) as Array<Record<string, unknown>>;
  return row ? rowToMaterial(row) : null;
}

export async function createSingleMaterial(userId: string, raw: RawMaterialInput): Promise<ReferenceMaterialView> {
  await dbReady;
  const norm = normalizeRawMaterial(raw);
  if (!norm.title) throw Object.assign(new Error('请填写素材标题'), { status: 400 });

  const id = crypto.randomUUID();
  const now = new Date();
  await db.insert(careerReferenceMaterials).values({
    id,
    userId,
    externalId: norm.externalId || `manual_${id.slice(0, 8)}`,
    sourceGroup: norm.sourceGroup || '手工补充素材',
    category: norm.category || '自定义业务素材',
    title: norm.title,
    summary: norm.summary,
    org: norm.org,
    materialDate: norm.materialDate,
    pmTracks: norm.pmTracks,
    domains: norm.domains,
    valueScore: norm.valueScore,
    relPath: norm.relPath,
    contentSnippet: norm.contentSnippet,
    status: 'shortlisted',
    learningNotes: '',
    positioning: 'unassigned',
    linkedSkillId: null,
    linkedFactId: '',
    createdAt: now,
    updatedAt: now,
  });

  const [created] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.id, id))
    .limit(1)) as Array<Record<string, unknown>>;
  return rowToMaterial(created);
}

export async function listReferenceMaterials(
  userId: string,
  query: {
    search?: string;
    track?: string;
    sourceGroup?: string;
    status?: string;
    limit?: number;
    offset?: number;
    includeLinked?: boolean;
  } = {},
): Promise<MaterialsListResponse> {
  await dbReady;
  const rows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))
    .orderBy(desc(careerReferenceMaterials.valueScore), desc(careerReferenceMaterials.updatedAt))) as Array<
    Record<string, unknown>
  >;

  const all = rows.map(rowToMaterial);
  const byStatus: Record<string, number> = {};
  const byTrack: Record<string, number> = {};
  const bySource: Record<string, number> = {};

  for (const item of all) {
    byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
    if (item.sourceGroup) bySource[item.sourceGroup] = (bySource[item.sourceGroup] ?? 0) + 1;
    for (const track of item.pmTracks) {
      byTrack[track] = (byTrack[track] ?? 0) + 1;
    }
  }

  const searchNorm = query.search ? normalize(query.search) : '';
  const trackFilter = (query.track ?? '').trim();
  const sourceFilter = (query.sourceGroup ?? '').trim();
  const statusFilter = (query.status ?? '').trim();

  const filtered = all.filter((item) => {
    if (statusFilter && item.status !== statusFilter) return false;
    if (sourceFilter && item.sourceGroup !== sourceFilter) return false;
    if (trackFilter && !item.pmTracks.includes(trackFilter)) return false;
    if (searchNorm) {
      const hay = normalize(`${item.title} ${item.summary} ${item.category} ${item.org} ${item.domains.join(' ')}`);
      if (!hay.includes(searchNorm)) return false;
    }
    return true;
  });

  const limit = Math.max(1, Math.min(200, Number(query.limit ?? 40)));
  const offset = Math.max(0, Number(query.offset ?? 0));

  const items = filtered.slice(offset, offset + limit);
  const pageIds = new Set(items.map((m) => m.id));
  return {
    items,
    ...(query.includeLinked ? {
      linkedOutsidePage: all.filter((m) => !pageIds.has(m.id) && (m.linkedGroups.length > 0 || m.linkedFactIds.length > 0)),
    } : {}),
    total: filtered.length,
    stats: {
      total: all.length,
      byStatus,
      byTrack,
      bySource,
    },
  };
}

export async function updateReferenceMaterial(
  userId: string,
  id: string,
  patch: {
    status?: MaterialStatus;
    learningNotes?: string;
    positioning?: MaterialPositioning;
    pmTracks?: string[];
    linkedGroups?: string[];
    linkedFactIds?: string[];
  },
): Promise<ReferenceMaterialView> {
  await dbReady;
  const [found] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(and(eq(careerReferenceMaterials.id, id), eq(careerReferenceMaterials.userId, userId)))
    .limit(1)) as Array<Record<string, unknown>>;
  if (!found) throw Object.assign(new Error('找不到该参考素材'), { status: 404 });

  if (patch.status && !VALID_STATUSES.has(patch.status)) {
    throw Object.assign(new Error('无效的素材状态'), { status: 400 });
  }
  if (patch.positioning && !VALID_POSITIONINGS.has(patch.positioning)) {
    throw Object.assign(new Error('无效的转化定位'), { status: 400 });
  }

  const nextLinkedFactIds =
    patch.linkedFactIds !== undefined ? cleanStringList(patch.linkedFactIds) : undefined;
  await db
    .update(careerReferenceMaterials)
    .set({
      status: patch.status ?? found.status,
      learningNotes: patch.learningNotes !== undefined ? patch.learningNotes : found.learningNotes,
      positioning: patch.positioning ?? found.positioning,
      pmTracks: patch.pmTracks !== undefined ? cleanStringList(patch.pmTracks) : found.pmTracks,
      linkedGroups: patch.linkedGroups !== undefined ? cleanStringList(patch.linkedGroups) : found.linkedGroups,
      ...(nextLinkedFactIds !== undefined
        ? {
            linkedFactIds: nextLinkedFactIds,
            linkedFactId: nextLinkedFactIds[0] ?? '',
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(careerReferenceMaterials.id, id), eq(careerReferenceMaterials.userId, userId)));

  const [updated] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.id, id))
    .limit(1)) as Array<Record<string, unknown>>;
  return rowToMaterial(updated);
}

/** Lists active materials explicitly bound to a master experience group and/or single factId. */
export async function listMaterialsLinkedToTarget(
  userId: string,
  target: { group?: string; factId?: string },
): Promise<ReferenceMaterialView[]> {
  await dbReady;
  const rows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;
  const all = rows.map(rowToMaterial).filter((m) => m.status !== 'archived');
  const normGroup = target.group ? normalize(target.group) : '';
  const targetFactId = target.factId?.trim() ?? '';
  return all.filter((m) => {
    const factMatch = Boolean(targetFactId && (m.linkedFactIds.includes(targetFactId) || m.linkedFactId === targetFactId));
    const groupMatch = Boolean(
      normGroup && m.linkedGroups.some((g) => normalize(g) === normGroup),
    );
    return factMatch || groupMatch;
  });
}

export async function deleteReferenceMaterial(userId: string, id: string): Promise<void> {
  await dbReady;
  await db
    .delete(careerReferenceMaterials)
    .where(and(eq(careerReferenceMaterials.id, id), eq(careerReferenceMaterials.userId, userId)));
}

function trackTagForDirection(direction: TargetDirectionView | null): string | null {
  if (!direction) return null;
  const preset =
    BUILTIN_DIRECTION_PRESETS.find((p) => p.key === direction.key) ??
    ROLE_PACK_PRESETS.flatMap((pack) => pack.directions).find((p) => p.key === direction.key);
  if (preset) return preset.trackTag;
  return direction.name.replace(/产品经理$/g, '').trim() || null;
}

export interface DocumentMaterialUploadInput {
  filename?: string;
  title?: string;
  bytes?: Buffer;
  text?: string;
  positioning?: MaterialPositioning;
  sourceGroup?: string;
  org?: string;
}

async function extractTextFromDocumentInput(input: DocumentMaterialUploadInput): Promise<{ text: string; warnings: string[] }> {
  if (typeof input.text === 'string' && input.text.trim()) {
    return { text: input.text.trim(), warnings: [] };
  }
  const name = (input.filename ?? '').trim();
  const lower = name.toLowerCase();
  const bytes = input.bytes ?? Buffer.alloc(0);
  if (bytes.length === 0) return { text: '', warnings: [] };

  if (lower.endsWith('.docx')) {
    const parsed = parseDocx(bytes);
    const text = parsed.lines.map((l) => l.text.trim()).filter(Boolean).join('\n');
    return { text, warnings: parsed.warnings };
  }
  if (lower.endsWith('.pdf')) {
    const { parsePdf } = await import('./pdf');
    const parsed = await parsePdf(bytes);
    const text = parsed.lines.map((l) => l.text.trim()).filter(Boolean).join('\n');
    return { text, warnings: parsed.warnings };
  }
  if (lower.endsWith('.pptx')) {
    const parsed = parsePptxText(bytes);
    return { text: parsed.text, warnings: parsed.warnings };
  }
  if (lower.endsWith('.xlsx')) {
    const parsed = parseXlsxText(bytes);
    return { text: parsed.text, warnings: parsed.warnings };
  }
  if (/\.(md|markdown|txt)$/i.test(lower) || !extname(lower)) {
    return { text: bytes.toString('utf8').trim(), warnings: [] };
  }
  throw Object.assign(
    new Error(`暂不支持文件「${name}」，请上传 .docx、文字版 .pdf、.pptx、.xlsx、.md 或 .txt 文件`),
    { status: 400 },
  );
}

/** Uploads user project files (.docx/.pdf/.md/.txt) or pasted notes into portable career-materials storage. */
export async function uploadDocumentMaterials(
  userId: string,
  inputs: DocumentMaterialUploadInput[],
): Promise<{ imported: number; updated: number; warnings: string[]; items: ReferenceMaterialView[] }> {
  await dbReady;
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw Object.assign(new Error('请至少上传 1 份文档或填写一段项目内容'), { status: 400 });
  }

  const directions = await listTargetDirections(userId);
  const enabledDirs = directions.filter((d) => d.enabled);
  const existingRows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;
  const byTitle = new Map<string, Record<string, unknown>>();
  for (const row of existingRows) {
    const tKey = normalize(String(row.title ?? ''));
    if (tKey) byTitle.set(tKey, row);
  }

  const dir = userMaterialsDir();
  const allWarnings: string[] = [];
  const resultIds: string[] = [];
  let imported = 0;
  let updated = 0;
  const now = new Date();

  for (const rawInput of inputs) {
    const { text, warnings } = await extractTextFromDocumentInput(rawInput);
    allWarnings.push(...warnings);
    const cleanText = text.replace(/\r\n/g, '\n').trim();
    if (!cleanText) continue;

    const rawName = (rawInput.filename ?? '').trim();
    const baseTitle = rawName ? basename(rawName, extname(rawName)) : '';
    const title = (rawInput.title ?? baseTitle).trim() || `项目素材 ${new Date().toLocaleDateString('zh-CN')}`;
    const safeSlug =
      title
        .replace(/[^\u4e00-\u9fffA-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'material';
    const fileId = `${safeSlug}-${crypto.randomUUID().slice(0, 8)}.md`;
    const fullPath = join(dir, fileId);
    writeFileSync(fullPath, `# ${title}\n\n${cleanText}\n`, 'utf8');
    const relPath = `career-materials/${fileId}`;

    const compact = cleanText.replace(/\s+/g, ' ').trim();
    const summary = compact.slice(0, 180);
    const contentSnippet = cleanText.slice(0, 1200);
    const domains = cleanStringList([...conceptsOf(cleanText), ...extractNamedSkills(cleanText)]).slice(0, 8);
    const hayNorm = normalize(`${title} ${cleanText.slice(0, 3000)}`);
    const matchedTracks = cleanStringList(
      enabledDirs
        .filter((d) => d.focusKeywords.some((kw) => kw.trim().length >= 2 && hayNorm.includes(normalize(kw))))
        .map((d) => trackTagForDirection(d) || d.name),
    );
    const pmTracks = matchedTracks.length > 0 ? matchedTracks : ['项目素材'];
    const positioning: MaterialPositioning =
      rawInput.positioning && VALID_POSITIONINGS.has(rawInput.positioning) && rawInput.positioning !== 'unassigned'
        ? rawInput.positioning
        : 'verified_work';
    const sourceGroup = (rawInput.sourceGroup ?? '').trim() || '个人上传文档';
    const org = (rawInput.org ?? '').trim();

    const existing = byTitle.get(normalize(title));
    if (existing) {
      const id = String(existing.id);
      await db
        .update(careerReferenceMaterials)
        .set({
          sourceGroup,
          summary,
          org: org || String(existing.org ?? ''),
          pmTracks,
          domains,
          valueScore: Math.max(78, Number(existing.valueScore ?? 0)),
          relPath,
          contentSnippet,
          positioning:
            rawInput.positioning && VALID_POSITIONINGS.has(rawInput.positioning)
              ? rawInput.positioning
              : (existing.positioning as MaterialPositioning),
          status: existing.status === 'pool' ? 'shortlisted' : existing.status,
          updatedAt: now,
        })
        .where(and(eq(careerReferenceMaterials.id, id), eq(careerReferenceMaterials.userId, userId)));
      updated += 1;
      resultIds.push(id);
    } else {
      const id = crypto.randomUUID();
      await db.insert(careerReferenceMaterials).values({
        id,
        userId,
        externalId: `upload_${id.slice(0, 8)}`,
        sourceGroup,
        category: positioning === 'verified_work' ? '项目底稿' : '参考案例',
        title,
        summary,
        org,
        materialDate: now.toISOString().slice(0, 10),
        pmTracks,
        domains,
        valueScore: 78,
        relPath,
        contentSnippet,
        status: 'shortlisted',
        learningNotes: '',
        positioning,
        linkedSkillId: null,
        linkedFactId: '',
        linkedGroups: [],
        linkedFactIds: [],
        createdAt: now,
        updatedAt: now,
      });
      imported += 1;
      resultIds.push(id);
      byTitle.set(normalize(title), { id, title, positioning, status: 'shortlisted', org: '' });
    }
  }

  if (resultIds.length === 0) {
    throw Object.assign(
      new Error('未能从上传的文件或文本中提取到有效文字（扫描版 PDF 请先转为文字版或直接粘贴文本）'),
      { status: 400 },
    );
  }

  const freshRows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;
  const idSet = new Set(resultIds);
  const items = freshRows.map(rowToMaterial).filter((m) => idSet.has(m.id));
  return { imported, updated, warnings: Array.from(new Set(allWarnings)), items };
}

function splitMatchTokens(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (tok: string) => {
    const clean = tok.trim().replace(/^[-·•\d.]+|[-·•]+$/g, '');
    const n = normalize(clean);
    if (!clean || n.length < 2 || seen.has(n)) return;
    seen.add(n);
    out.push(clean);
  };
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9._+-]{1,22}/g)) add(m[0]);
  for (const seg of text.split(/[\s、，,。；;：:（）()【】「」|/\\\-]+/)) {
    const s = seg.trim();
    if (/^[\u4e00-\u9fff]{2,12}$/.test(s)) add(s);
  }
  return out;
}

const EXPERIENCE_SECTIONS = new Set(['工作经历', '实习经历', '项目经历', '科研经历']);

export async function recommendMaterialBindingsForMaster(
  userId: string,
  options: {
    strictness?: MaterialBindingStrictness;
    maxPerGroup?: number;
    onlyMaterialIds?: string[];
    targetGroup?: string;
  } = {},
): Promise<RecommendMasterMaterialsResponse> {
  await dbReady;
  const strictness: MaterialBindingStrictness =
    options.strictness === 'strict' || options.strictness === 'broad' ? options.strictness : 'balanced';
  const threshold = strictness === 'strict' ? 50 : strictness === 'broad' ? 20 : 34;
  const maxPerGroup = Math.max(1, Math.min(12, Number(options.maxPerGroup ?? 5)));

  const [masterRow] = (await db
    .select()
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(desc(careerMasterRevisions.revision))
    .limit(1)) as Array<{ facts: unknown }>;

  const allFacts = Array.isArray(masterRow?.facts) ? (masterRow.facts as Fact[]) : [];
  const activeFacts = allFacts.filter((f) => f && !f.archived);

  interface GroupBucket {
    section: string;
    group: string;
    headerText: string;
    org: string;
    role: string;
    bullets: string[];
  }
  const bucketMap = new Map<string, GroupBucket>();
  for (const f of activeFacts) {
    const isExp = EXPERIENCE_SECTIONS.has(f.section) || f.kind === 'header';
    if (!isExp || !f.group?.trim()) continue;
    const key = f.group.trim();
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = {
        section: f.section,
        group: key,
        headerText: f.kind === 'header' ? f.text : key,
        org: f.entry?.org ?? '',
        role: f.entry?.title ?? '',
        bullets: [],
      };
      bucketMap.set(key, bucket);
    }
    if (f.kind === 'header') {
      bucket.headerText = f.text;
      if (f.entry?.org) bucket.org = f.entry.org;
      if (f.entry?.title) bucket.role = f.entry.title;
    } else if (f.kind === 'bullet' && f.text.trim()) {
      bucket.bullets.push(f.text.trim());
    }
  }

  let groups = Array.from(bucketMap.values());
  if (options.targetGroup?.trim()) {
    const targetNorm = normalize(options.targetGroup);
    groups = groups.filter((g) => normalize(g.group) === targetNorm);
  }

  const matRows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;
  const allActiveMaterials = matRows.map(rowToMaterial).filter((m) => m.status !== 'archived');
  const onlySet =
    Array.isArray(options.onlyMaterialIds) && options.onlyMaterialIds.length > 0
      ? new Set(options.onlyMaterialIds)
      : null;
  const candidateMaterials = onlySet
    ? allActiveMaterials.filter((m) => onlySet.has(m.id))
    : allActiveMaterials;

  const unboundMaterialCount = allActiveMaterials.filter(
    (m) => m.linkedGroups.length === 0 && m.linkedFactIds.length === 0 && !m.linkedFactId,
  ).length;

  const localTextCache = new Map<string, string>();
  const getMaterialCorpus = (m: ReferenceMaterialView) => {
    let localHead = localTextCache.get(m.id);
    if (localHead === undefined) {
      const resolved = m.relPath ? resolveMaterialLocalPath(m.relPath) : null;
      if (resolved && /\.(md|markdown|txt)$/i.test(resolved)) {
        try {
          localHead = readFileSync(resolved, 'utf8').slice(0, 2500);
        } catch {
          localHead = '';
        }
      } else {
        localHead = '';
      }
      localTextCache.set(m.id, localHead);
    }
    return [m.title, m.org, m.sourceGroup, m.category, m.summary, m.domains.join(' '), m.contentSnippet, localHead]
      .filter(Boolean)
      .join('\n');
  };

  const results: GroupMaterialRecommendation[] = [];

  for (const g of groups) {
    const groupNorm = normalize(g.group);
    const existingLinkedCount = allActiveMaterials.filter((m) =>
      m.linkedGroups.some((lg) => normalize(lg) === groupNorm),
    ).length;

    const groupBody = `${g.headerText}\n${g.bullets.join('\n')}`;
    const groupNormText = normalize(groupBody);
    const groupConcepts = new Set(conceptsOf(groupBody));
    const groupSkills = new Set(extractNamedSkills(groupBody).map((s) => normalize(s)));
    const headerTokens = splitMatchTokens(`${g.org} ${g.headerText}`);

    const candidates: MaterialBindingCandidate[] = [];

    for (const m of candidateMaterials) {
      if (m.linkedGroups.some((lg) => normalize(lg) === groupNorm)) continue;

      const corpus = getMaterialCorpus(m);
      const corpusNorm = normalize(corpus);
      if (!corpusNorm) continue;

      let score = 0;
      const reasons: string[] = [];

      const orgNorm = normalize(m.org);
      const groupOrgNorm = normalize(g.org);
      let orgOrHeaderDirectHit = false;
      if (orgNorm && groupOrgNorm && (orgNorm.includes(groupOrgNorm) || groupOrgNorm.includes(orgNorm))) {
        score += 42;
        orgOrHeaderDirectHit = true;
        reasons.push(`同组织/公司匹配：${m.org || g.org}`);
      } else {
        const directHits = headerTokens.filter((tok) => {
          const tNorm = normalize(tok);
          return tNorm.length >= 3 && corpusNorm.includes(tNorm);
        });
        if (directHits.length > 0) {
          score += Math.min(38, 22 + directHits.length * 8);
          orgOrHeaderDirectHit = true;
          reasons.push(`命中经历名称关键词：${directHits.slice(0, 3).join('、')}`);
        }
      }

      const matConcepts = new Set(conceptsOf(corpus));
      const sharedConcepts = [...groupConcepts].filter((c) => matConcepts.has(c));
      if (sharedConcepts.length > 0) {
        score += Math.min(28, sharedConcepts.length * 7);
        reasons.push(`对齐业务域：${sharedConcepts.slice(0, 3).join('、')}`);
      }

      const matSkills = extractNamedSkills(corpus).map((s) => normalize(s));
      const sharedSkills = matSkills.filter((sk) => groupSkills.has(sk));
      if (sharedSkills.length > 0) {
        score += Math.min(18, sharedSkills.length * 6);
        reasons.push(`共用工具/技能：${sharedSkills.slice(0, 3).join('、')}`);
      }

      const sim = similarity(groupNormText.slice(0, 800), corpusNorm.slice(0, 1200));
      if (sim > 0.06) {
        const simPts = Math.min(20, Math.round(sim * 45));
        score += simPts;
        if (reasons.length === 0) {
          reasons.push('文本语境高度重合');
        }
      }

      const cappedScore = Math.min(100, Math.round(score));
      if (cappedScore < threshold || reasons.length === 0) continue;

      let suggestedPositioning: MaterialPositioning = m.positioning;
      let roleReason = '';
      if (suggestedPositioning !== 'unassigned') {
        roleReason =
          suggestedPositioning === 'verified_work'
            ? '沿用已标记角色「我的项目底稿」'
            : '沿用已标记角色「参考案例/作品集」';
      } else {
        const personalCue = /周报|复盘|述职|prd|需求文档|项目总结|汇报|个人|底稿/i.test(
          `${m.title} ${m.sourceGroup} ${m.category}`,
        );
        if (orgOrHeaderDirectHit || (personalCue && cappedScore >= 40)) {
          suggestedPositioning = 'verified_work';
          roleReason = orgOrHeaderDirectHit
            ? '命中同公司/项目名，建议标为「📘 我的项目底稿」'
            : '文档特征偏向亲历底稿，建议标为「📘 我的项目底稿」';
        } else {
          suggestedPositioning = 'domain_study';
          roleReason = '跨项目方法论/业务专题对齐，建议标为「📙 行业参考案例」';
        }
      }

      candidates.push({
        material: m,
        matchScore: cappedScore,
        matchReasons: reasons,
        suggestedPositioning,
        roleReason,
        defaultChecked: false,
      });
    }

    candidates.sort((a, b) => b.matchScore - a.matchScore || b.material.valueScore - a.material.valueScore);
    const trimmed = candidates.slice(0, maxPerGroup).map((c, idx) => ({
      ...c,
      defaultChecked: idx < 3 && c.matchScore >= (strictness === 'broad' ? 32 : 44),
    }));

    results.push({
      section: g.section,
      group: g.group,
      headerText: g.headerText,
      bulletCount: g.bullets.length,
      existingLinkedCount,
      candidates: trimmed,
    });
  }

  const totalRecommendedCount = results.reduce((sum, g) => sum + g.candidates.length, 0);
  return {
    strictness,
    groups: results,
    totalRecommendedCount,
    unboundMaterialCount,
  };
}

export async function applyMaterialBindingsToMaster(
  userId: string,
  bindings: Array<{ materialId: string; addGroups: string[]; positioning?: MaterialPositioning }>,
): Promise<{ updatedCount: number; materials: ReferenceMaterialView[] }> {
  await dbReady;
  if (!Array.isArray(bindings) || bindings.length === 0) {
    return { updatedCount: 0, materials: [] };
  }

  const rows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;
  const byId = new Map<string, ReferenceMaterialView>(rows.map((r) => [String(r.id), rowToMaterial(r)]));
  const now = new Date();
  const touchedIds: string[] = [];

  db.transaction((tx: { update: typeof db.update }) => {
    for (const item of bindings) {
      const mat = byId.get(item.materialId);
      if (!mat) continue;
      const mergedGroups = cleanStringList([...mat.linkedGroups, ...(item.addGroups ?? [])]);
      const nextPos =
        item.positioning && VALID_POSITIONINGS.has(item.positioning) && item.positioning !== 'unassigned'
          ? item.positioning
          : mat.positioning;

      tx.update(careerReferenceMaterials)
        .set({
          linkedGroups: mergedGroups,
          positioning: nextPos,
          status: mat.status === 'pool' ? 'shortlisted' : mat.status,
          updatedAt: now,
        })
        .where(and(eq(careerReferenceMaterials.id, mat.id), eq(careerReferenceMaterials.userId, userId)))
        .run();
      touchedIds.push(mat.id);
    }
  });

  if (touchedIds.length === 0) return { updatedCount: 0, materials: [] };
  const refreshed = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;
  const touchedSet = new Set(touchedIds);
  return {
    updatedCount: touchedIds.length,
    materials: refreshed.map(rowToMaterial).filter((m) => touchedSet.has(m.id)),
  };
}

/** Deterministic recommender scoring reference materials against active direction + optional target/discovered job JD. */
export async function recommendMaterialsForTarget(
  userId: string,
  params: { directionId?: string; jobId?: string; discoveredJobId?: string; limit?: number } = {},
): Promise<{
  direction: TargetDirectionView | null;
  job: { id: string; company: string; title: string; source: 'job' | 'discovered' } | null;
  recommendations: MaterialRecommendation[];
}> {
  const [directions, settingsRows] = await Promise.all([
    listTargetDirections(userId),
    db
      .select({ careerProfile: careerDiscoverySettings.careerProfile })
      .from(careerDiscoverySettings)
      .where(eq(careerDiscoverySettings.userId, userId))
      .limit(1),
  ]);
  const storedProfile = (settingsRows[0]?.careerProfile ?? {}) as Record<string, unknown>;
  const primaryDirectionKey =
    typeof storedProfile.primaryDirectionKey === 'string' ? storedProfile.primaryDirectionKey : '';

  const direction =
    (params.directionId
      ? directions.find((d) => d.id === params.directionId || d.key === params.directionId)
      : undefined) ??
    (primaryDirectionKey
      ? directions.find((d) => d.key === primaryDirectionKey && d.enabled)
      : undefined) ??
    directions.find((d) => d.confirmed && d.enabled) ??
    directions.find((d) => d.enabled) ??
    null;

  let jobSummary: {
    id: string;
    company: string;
    title: string;
    jd: string;
    requirements: Requirement[];
    source: 'job' | 'discovered';
  } | null = null;
  if (params.jobId) {
    const [jobRow] = (await db
      .select()
      .from(careerJobs)
      .where(and(eq(careerJobs.id, params.jobId), eq(careerJobs.userId, userId)))
      .limit(1)) as Array<Record<string, unknown>>;
    if (jobRow) {
      jobSummary = {
        id: String(jobRow.id),
        company: String(jobRow.company),
        title: String(jobRow.title),
        jd: String(jobRow.jd ?? ''),
        requirements: Array.isArray(jobRow.requirements) ? (jobRow.requirements as Requirement[]) : [],
        source: 'job',
      };
    }
  }
  if (!jobSummary && params.discoveredJobId) {
    const [discRow] = (await db
      .select()
      .from(careerDiscoveredJobs)
      .where(and(eq(careerDiscoveredJobs.id, params.discoveredJobId), eq(careerDiscoveredJobs.userId, userId)))
      .limit(1)) as Array<Record<string, unknown>>;
    if (discRow) {
      jobSummary = {
        id: String(discRow.id),
        company: String(discRow.company),
        title: String(discRow.title),
        jd: String(discRow.jd ?? ''),
        requirements: Array.isArray(discRow.requirements) ? (discRow.requirements as Requirement[]) : [],
        source: 'discovered',
      };
    }
  }

  const rows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;

  const materials = rows.map(rowToMaterial).filter((m) => m.status !== 'archived');
  const trackTag = trackTagForDirection(direction);
  const dirKeywords = direction ? [...direction.focusKeywords, ...direction.prioritySkills] : [];

  const jobConcepts = new Set<string>();
  const jobTokens = new Set<string>();
  if (jobSummary) {
    for (const c of conceptsOf(`${jobSummary.title} ${jobSummary.jd}`)) jobConcepts.add(c);
    for (const req of jobSummary.requirements) {
      for (const c of req.concepts ?? []) jobConcepts.add(c);
    }
    for (const sk of extractNamedSkills(`${jobSummary.title} ${jobSummary.jd}`)) {
      jobTokens.add(normalize(sk));
    }
  }

  const scored: MaterialRecommendation[] = [];

  for (const m of materials) {
    const hay = `${m.title} ${m.summary} ${m.category} ${m.domains.join(' ')} ${m.contentSnippet.slice(0, 600)}`;
    const hayNorm = normalize(hay);
    let score = Math.round(m.valueScore * 0.25);
    const reasons: string[] = [];

    if (trackTag && m.pmTracks.includes(trackTag)) {
      score += 28;
      reasons.push(`归属「${trackTag}」方向核心素材`);
    }

    const dirHits: string[] = [];
    for (const kw of dirKeywords) {
      const kNorm = normalize(kw);
      if (kNorm.length >= 2 && hayNorm.includes(kNorm)) {
        dirHits.push(kw);
      }
    }
    if (dirHits.length > 0) {
      score += Math.min(24, dirHits.length * 6);
      reasons.push(`命中方向关键词：${dirHits.slice(0, 3).join('、')}`);
    }

    if (jobSummary) {
      const matConcepts = new Set(conceptsOf(hay));
      const sharedConcepts = [...jobConcepts].filter((c) => matConcepts.has(c));
      if (sharedConcepts.length > 0) {
        score += Math.min(25, sharedConcepts.length * 7);
        reasons.push(`对齐岗位要素：${sharedConcepts.slice(0, 3).join('、')}`);
      }
      const tokenHits = [...jobTokens].filter((t) => t.length >= 2 && hayNorm.includes(t));
      if (tokenHits.length > 0) {
        score += Math.min(15, tokenHits.length * 5);
        reasons.push(`命中岗位工具/术语：${tokenHits.slice(0, 3).join('、')}`);
      }
    }

    if (m.status === 'learning' || m.status === 'shortlisted') {
      score += 4;
    }

    if (reasons.length === 0 && !trackTag && !jobSummary) {
      reasons.push(`高价值精选（评分 ${m.valueScore}）`);
    }
    if (reasons.length === 0) continue;

    const suggestedFocus =
      m.domains[0] && direction
        ? `结合「${direction.name}」拆解其中的${m.domains[0]}业务流、指标口径与人工边界`
        : '拆解问题定义、核心规则设计、异常兜底与量化验收指标';

    scored.push({
      material: m,
      matchScore: Math.min(100, score),
      matchReasons: reasons,
      suggestedFocus,
    });
  }

  scored.sort((a, b) => b.matchScore - a.matchScore || b.material.valueScore - a.material.valueScore);
  const limit = Math.max(1, Math.min(50, Number(params.limit ?? 12)));

  return {
    direction,
    job: jobSummary
      ? {
          id: jobSummary.id,
          company: jobSummary.company,
          title: jobSummary.title,
          source: jobSummary.source,
        }
      : null,
    recommendations: scored.slice(0, limit),
  };
}

function deterministicMaterialPlan(material: ReferenceMaterialView, directionName?: string): string {
  const dirLabel = directionName || material.pmTracks[0] || '目标产品经理';
  return [
    `【学习目标（面向 ${dirLabel}）】`,
    `吃透《${material.title}》背后的真实业务场景、产品流程与技术边界，做到面试追问不露馅，再决定以“专题研究 / 方案作品集 / 已核实经历”转化入稿。`,
    '',
    '【三步拆解清单】',
    '1. 问题与口径：梳理原人工流程痛点、核心实体与不可混算的数据指标口径。',
    '2. 方案与闸门：画出端到端状态机/流程，明确哪些由确定性规则或模型完成、哪些必须人工复核放行。',
    '3. 验收与复盘：提炼覆盖范围、效率对比、准确率及脱敏口径（避免泄露内部敏感数据）。',
    '',
    '【面试深挖自测题（能流利作答再写入简历）】',
    `Q1. 在《${material.title}》场景里，最初业务卡点是什么？为什么不能只靠单一脚本或通用大模型直接解决？`,
    'Q2. 如果线上发生边界异常（字段漂移 / 低置信度 / 人工审批差异），你的产品策略和兜底机制怎么设计？',
    'Q3. 如果让你用 30 秒向面试官讲清你的独立判断与可验证结果，你会引用哪 2 个核心指标？',
  ].join('\n');
}

/** Sends a company/industry reference material to Skill Growth for structured learning & self-check. */
export async function sendMaterialToGrowth(
  userId: string,
  materialId: string,
  input: { targetJobIds?: string[]; directionName?: string; generatePlan?: boolean } = {},
  model?: LanguageModel,
) {
  await dbReady;
  const [row] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(and(eq(careerReferenceMaterials.id, materialId), eq(careerReferenceMaterials.userId, userId)))
    .limit(1)) as Array<Record<string, unknown>>;

  if (!row) throw Object.assign(new Error('找不到该参考素材'), { status: 404 });
  const material = rowToMaterial(row);

  let learningPlan = deterministicMaterialPlan(material, input.directionName);
  if (input.generatePlan && model) {
    try {
      const prompt = [
        `求职目标方向：${input.directionName || material.pmTracks.join(' / ') || '产品经理'}`,
        `参考公司/行业素材标题：${material.title}`,
        `来源分类：${material.sourceGroup} / ${material.category}`,
        `摘要：${material.summary || '无额外摘要'}`,
        '',
        '请输出一份精炼、务实的产品经理内化学习提纲（中文，约 280 字）：',
        '1) 需要吃透的核心业务逻辑与指标口径；',
        '2) 可迁移的产品方案设计要点与人工护栏；',
        '3) 3 道面试官最可能深挖的追问（附答题要点提示）；',
        '注意：严格提醒区分“真实参与项目”与“行业研究/方案作品集”，严禁虚构上线数据。',
      ].join('\n');
      const result = await generateText({ model, prompt });
      if (result.text.trim()) {
        learningPlan = result.text.trim();
      }
    } catch {
      // Fallback gracefully to deterministic plan
    }
  }

  const skillName = material.title.slice(0, 64);
  const upserted = await upsertSkillGrowth(userId, {
    id: material.linkedSkillId ?? undefined,
    skillName,
    sourceType: 'manual',
    targetJobIds: input.targetJobIds ?? [],
    status: 'learning',
    learningPlan,
    notes: material.learningNotes || material.summary,
  });

  await db
    .update(careerReferenceMaterials)
    .set({
      status: material.status === 'internalized' ? 'internalized' : 'learning',
      linkedSkillId: upserted.id,
      updatedAt: new Date(),
    })
    .where(and(eq(careerReferenceMaterials.id, material.id), eq(careerReferenceMaterials.userId, userId)));

  return {
    materialId: material.id,
    skillId: upserted.id,
    skillName: upserted.skillName,
    learningPlan: upserted.learningPlan,
  };
}

/**
 * Internalizes a studied reference material into a confirmed master-resume fact and optionally
 * triggers `skill_fusion` rewrite proposals on selected job drafts.
 */
export async function internalizeMaterialToMaster(
  userId: string,
  materialId: string,
  input: {
    text: string;
    positioning: MaterialPositioning;
    section?: '项目经历' | '工作经历' | '专业技能';
    group?: string;
    delivery?: 'prototype' | 'pilot' | 'live';
    applyDraftIds?: string[];
  },
  model?: LanguageModel,
) {
  await dbReady;
  const [row] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(and(eq(careerReferenceMaterials.id, materialId), eq(careerReferenceMaterials.userId, userId)))
    .limit(1)) as Array<Record<string, unknown>>;

  if (!row) throw Object.assign(new Error('找不到该参考素材'), { status: 404 });
  const material = rowToMaterial(row);

  if (!input.positioning || input.positioning === 'unassigned' || !VALID_POSITIONINGS.has(input.positioning)) {
    throw Object.assign(new Error('请先选择该素材在简历中的真实定位（专题拆解 / 方案作品集 / 本人真实参与）'), {
      status: 400,
    });
  }

  const rawText = (input.text ?? '').trim();
  if (!rawText) {
    throw Object.assign(new Error('请填写你内化理解并核实边界后的简历要点文本'), { status: 400 });
  }

  const meta = MATERIAL_POSITIONING_META[input.positioning];
  const framingPrefix =
    input.positioning === 'domain_study' && !/专题|研究|调研|拆解/.test(rawText)
      ? '【业务专题研究】'
      : input.positioning === 'portfolio_case' && !/方案|原型|作品集|规划/.test(rawText)
        ? '【产品方案作品集】'
        : '';
  const finalText = `${framingPrefix}${rawText}`;

  const skillName = material.title.slice(0, 64);
  let skillId = material.linkedSkillId;
  if (!skillId) {
    const upserted = await upsertSkillGrowth(userId, {
      skillName,
      sourceType: 'manual',
      status: 'learning',
      learningPlan: deterministicMaterialPlan(material),
      notes: finalText,
    });
    skillId = upserted.id;
  }

  const imported = await importLearnedSkill(userId, skillId, {
    skillName,
    text: finalText,
    section: input.section ?? meta.defaultSection,
    group:
      input.group?.trim() ||
      (input.positioning === 'verified_work'
        ? material.title.slice(0, 36)
        : `${material.title.slice(0, 30)}（${meta.label}）`),
    delivery: input.delivery ?? meta.defaultDelivery,
  });

  await db
    .update(careerReferenceMaterials)
    .set({
      status: 'internalized',
      positioning: input.positioning,
      learningNotes: finalText,
      linkedSkillId: imported.skillId,
      linkedFactId: imported.factId,
      updatedAt: new Date(),
    })
    .where(and(eq(careerReferenceMaterials.id, material.id), eq(careerReferenceMaterials.userId, userId)));

  let applyResults: Array<{ draftId: string; proposalCount: number; note: string }> = [];
  const draftIds = Array.isArray(input.applyDraftIds) ? input.applyDraftIds.filter(Boolean) : [];
  if (draftIds.length > 0) {
    const applied = await applySkillToDrafts(userId, imported.skillId, draftIds, model, finalText);
    applyResults = applied.results.map((r) => ({
      draftId: r.draftId,
      proposalCount: r.proposalCount,
      note: r.note,
    }));
  }

  const [updated] = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.id, material.id))
    .limit(1)) as Array<Record<string, unknown>>;

  return {
    material: rowToMaterial(updated),
    masterRevision: imported.masterRevision,
    factId: imported.factId,
    skillId: imported.skillId,
    applyResults,
  };
}
