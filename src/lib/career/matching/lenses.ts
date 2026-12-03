import { asc, and, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerMatchLenses } from '@/lib/db/schema-career';
import type {
  MatchLensPreferenceOverrides,
  MatchLensView,
  MatchLensWeights,
} from './types';

export interface BuiltinMatchLensPreset {
  idSuffix: string;
  name: string;
  description: string;
  isDefault: boolean;
  weights: MatchLensWeights;
  directionBoost: string[];
  preferenceOverrides: MatchLensPreferenceOverrides;
  sortOrder: number;
}

export const BUILTIN_MATCH_LENSES: BuiltinMatchLensPreset[] = [
  {
    idSuffix: 'lens_balanced',
    name: '综合均衡（推荐）',
    description: '兼顾已有简历凭证、求职方向契合度、薪资城市偏好，以及外部参考素材的微调潜力。',
    isDefault: true,
    weights: {
      resume_evidence: 45,
      direction_fit: 25,
      material_potential: 10,
      preference_fit: 20,
    },
    directionBoost: [],
    preferenceOverrides: {},
    sortOrder: 0,
  },
  {
    idSuffix: 'lens_evidence_first',
    name: '硬核凭证优先',
    description: '重点看已确认母简历经历是否硬核命中 JD 要求，适合稳健冲刺高把握面邀。',
    isDefault: false,
    weights: {
      resume_evidence: 65,
      direction_fit: 20,
      material_potential: 5,
      preference_fit: 10,
    },
    directionBoost: [],
    preferenceOverrides: {},
    sortOrder: 1,
  },
  {
    idSuffix: 'lens_pivot_potential',
    name: '方向转型 / 潜力探索',
    description: '提高目标方向与公司/行业参考素材及在学技能权重，用于发掘可快速补课或包装作品集切入的机会。',
    isDefault: false,
    weights: {
      resume_evidence: 30,
      direction_fit: 35,
      material_potential: 25,
      preference_fit: 10,
    },
    directionBoost: [],
    preferenceOverrides: {},
    sortOrder: 2,
  },
  {
    idSuffix: 'lens_salary_life',
    name: '薪资与生活条件优先',
    description: '优先筛选符合期望薪资、目标城市与工作方式（如远程/双休）的岗位，避免无效沟通。',
    isDefault: false,
    weights: {
      resume_evidence: 35,
      direction_fit: 15,
      material_potential: 10,
      preference_fit: 40,
    },
    directionBoost: [],
    preferenceOverrides: {},
    sortOrder: 3,
  },
];

function builtinId(userId: string, suffix: string): string {
  return `${userId}:${suffix}`;
}

export function normalizeLensWeights(raw: unknown, fallback?: MatchLensWeights): MatchLensWeights {
  const base = fallback ?? BUILTIN_MATCH_LENSES[0].weights;
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const clamp = (val: unknown, def: number) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.min(100, Math.round(n)) : def;
  };
  const next: MatchLensWeights = {
    resume_evidence: clamp(src.resume_evidence, base.resume_evidence),
    direction_fit: clamp(src.direction_fit, base.direction_fit),
    material_potential: clamp(src.material_potential, base.material_potential),
    preference_fit: clamp(src.preference_fit, base.preference_fit),
  };
  const sum =
    next.resume_evidence + next.direction_fit + next.material_potential + next.preference_fit;
  if (sum <= 0) return { ...base };
  return next;
}

function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
        .slice(0, 20),
    ),
  );
}

function normalizePreferenceOverrides(raw: unknown): MatchLensPreferenceOverrides {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, unknown>;
  const out: MatchLensPreferenceOverrides = {};
  if (src.minSalaryK !== undefined && Number.isFinite(Number(src.minSalaryK))) {
    out.minSalaryK = Math.max(0, Math.round(Number(src.minSalaryK)));
  }
  const cities = normalizeStringArray(src.preferredCities);
  if (cities.length) out.preferredCities = cities;
  const workModes = normalizeStringArray(src.workModes);
  if (workModes.length) out.workModes = workModes;
  const stages = normalizeStringArray(src.companyStages);
  if (stages.length) out.companyStages = stages;
  const mustInclude = normalizeStringArray(src.mustIncludeKeywords);
  if (mustInclude.length) out.mustIncludeKeywords = mustInclude;
  const exclude = normalizeStringArray(src.excludeKeywords);
  if (exclude.length) out.excludeKeywords = exclude;
  return out;
}

function rowToLensView(row: Record<string, unknown>): MatchLensView {
  return {
    id: String(row.id),
    userId: typeof row.userId === 'string' ? row.userId : undefined,
    name: String(row.name ?? ''),
    description: String(row.description ?? ''),
    isBuiltin: Boolean(row.isBuiltin),
    isDefault: Boolean(row.isDefault),
    weights: normalizeLensWeights(row.weights),
    directionBoost: normalizeStringArray(row.directionBoost),
    preferenceOverrides: normalizePreferenceOverrides(row.preferenceOverrides),
    sortOrder: Number(row.sortOrder ?? 0),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : undefined,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : undefined,
  };
}

export async function ensureBuiltinMatchLenses(userId: string): Promise<void> {
  await dbReady;
  const existing = await db
    .select({ id: careerMatchLenses.id, isDefault: careerMatchLenses.isDefault })
    .from(careerMatchLenses)
    .where(eq(careerMatchLenses.userId, userId));

  const existingIds = new Set(existing.map((r: { id: string }) => r.id));
  const hasAnyDefault = existing.some((r: { isDefault: boolean }) => Boolean(r.isDefault));
  const missing = BUILTIN_MATCH_LENSES.filter(
    (preset) => !existingIds.has(builtinId(userId, preset.idSuffix)),
  );
  if (missing.length === 0) return;

  const now = new Date();
  db.transaction((tx: { insert: typeof db.insert }) => {
    for (const preset of missing) {
      tx.insert(careerMatchLenses)
        .values({
          id: builtinId(userId, preset.idSuffix),
          userId,
          name: preset.name,
          description: preset.description,
          isBuiltin: true,
          isDefault: !hasAnyDefault && preset.isDefault,
          weights: preset.weights,
          directionBoost: preset.directionBoost,
          preferenceOverrides: preset.preferenceOverrides,
          sortOrder: preset.sortOrder,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  });
}

export async function listMatchLenses(userId: string): Promise<MatchLensView[]> {
  await ensureBuiltinMatchLenses(userId);
  const rows = await db
    .select()
    .from(careerMatchLenses)
    .where(eq(careerMatchLenses.userId, userId))
    .orderBy(asc(careerMatchLenses.sortOrder), asc(careerMatchLenses.createdAt));

  return (rows as Array<Record<string, unknown>>).map(rowToLensView);
}

export async function getMatchLens(userId: string, lensId?: string): Promise<MatchLensView> {
  const list = await listMatchLenses(userId);
  if (lensId) {
    const exact = list.find((l) => l.id === lensId);
    if (exact) return exact;
  }
  return list.find((l) => l.isDefault) ?? list[0];
}

export async function upsertMatchLens(
  userId: string,
  input: {
    id?: string;
    name?: string;
    description?: string;
    weights?: Partial<MatchLensWeights>;
    directionBoost?: string[];
    preferenceOverrides?: MatchLensPreferenceOverrides;
    isDefault?: boolean;
  },
): Promise<MatchLensView> {
  const list = await listMatchLenses(userId);
  const now = new Date();

  if (input.id) {
    const existing = list.find((l) => l.id === input.id);
    if (!existing) throw Object.assign(new Error('找不到要编辑的评分视角'), { status: 404 });

    const nextName =
      input.name !== undefined ? input.name.trim().slice(0, 50) || existing.name : existing.name;
    const nextDesc =
      input.description !== undefined ? input.description.trim().slice(0, 200) : existing.description;
    const nextWeights =
      input.weights !== undefined
        ? normalizeLensWeights(input.weights, existing.weights)
        : existing.weights;
    const nextDirectionBoost =
      input.directionBoost !== undefined
        ? normalizeStringArray(input.directionBoost)
        : existing.directionBoost;
    const nextPrefOverrides =
      input.preferenceOverrides !== undefined
        ? normalizePreferenceOverrides(input.preferenceOverrides)
        : existing.preferenceOverrides;
    const nextIsDefault = input.isDefault !== undefined ? Boolean(input.isDefault) : existing.isDefault;

    db.transaction((tx: { update: typeof db.update }) => {
      if (nextIsDefault) {
        tx.update(careerMatchLenses)
          .set({ isDefault: false, updatedAt: now })
          .where(eq(careerMatchLenses.userId, userId))
          .run();
      }
      tx.update(careerMatchLenses)
        .set({
          name: nextName,
          description: nextDesc,
          weights: nextWeights,
          directionBoost: nextDirectionBoost,
          preferenceOverrides: nextPrefOverrides,
          isDefault: nextIsDefault,
          updatedAt: now,
        })
        .where(and(eq(careerMatchLenses.id, existing.id), eq(careerMatchLenses.userId, userId)))
        .run();
    });

    const updated = await listMatchLenses(userId);
    return updated.find((l) => l.id === existing.id)!;
  }

  const name = (input.name ?? '').trim().slice(0, 50);
  if (!name) throw Object.assign(new Error('请填写评分视角名称'), { status: 400 });
  const id = crypto.randomUUID();
  const maxSort = list.reduce((m, item) => Math.max(m, item.sortOrder), 0);
  const weights = normalizeLensWeights(input.weights);
  const directionBoost = normalizeStringArray(input.directionBoost);
  const preferenceOverrides = normalizePreferenceOverrides(input.preferenceOverrides);
  const isDefault = input.isDefault === true;

  db.transaction((tx: { insert: typeof db.insert; update: typeof db.update }) => {
    if (isDefault) {
      tx.update(careerMatchLenses)
        .set({ isDefault: false, updatedAt: now })
        .where(eq(careerMatchLenses.userId, userId))
        .run();
    }
    tx.insert(careerMatchLenses)
      .values({
        id,
        userId,
        name,
        description: (input.description ?? '').trim().slice(0, 200),
        isBuiltin: false,
        isDefault,
        weights,
        directionBoost,
        preferenceOverrides,
        sortOrder: maxSort + 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  });

  const updated = await listMatchLenses(userId);
  return updated.find((l) => l.id === id)!;
}

export async function duplicateMatchLens(
  userId: string,
  sourceId: string,
  customName?: string,
): Promise<MatchLensView> {
  const list = await listMatchLenses(userId);
  const source = list.find((l) => l.id === sourceId);
  if (!source) throw Object.assign(new Error('找不到要复制的评分视角'), { status: 404 });

  return upsertMatchLens(userId, {
    name: (customName?.trim() || `${source.name}（副本）`).slice(0, 50),
    description: source.description,
    weights: { ...source.weights },
    directionBoost: [...source.directionBoost],
    preferenceOverrides: { ...source.preferenceOverrides },
    isDefault: false,
  });
}

export async function deleteMatchLens(userId: string, lensId: string): Promise<void> {
  const list = await listMatchLenses(userId);
  const target = list.find((l) => l.id === lensId);
  if (!target) throw Object.assign(new Error('找不到该评分视角'), { status: 404 });
  if (target.isBuiltin) {
    throw Object.assign(new Error('内置评分视角不可删除，可点击「重置默认」或「复制扩展」'), {
      status: 400,
    });
  }

  const now = new Date();
  db.transaction((tx: { delete: typeof db.delete; update: typeof db.update }) => {
    tx.delete(careerMatchLenses)
      .where(and(eq(careerMatchLenses.id, lensId), eq(careerMatchLenses.userId, userId)))
      .run();
    if (target.isDefault) {
      const fallbackId = list.find((l) => l.id !== lensId && l.isBuiltin)?.id ?? list.find((l) => l.id !== lensId)?.id;
      if (fallbackId) {
        tx.update(careerMatchLenses)
          .set({ isDefault: true, updatedAt: now })
          .where(and(eq(careerMatchLenses.id, fallbackId), eq(careerMatchLenses.userId, userId)))
          .run();
      }
    }
  });
}

export async function resetBuiltinMatchLens(userId: string, lensId: string): Promise<MatchLensView> {
  const list = await listMatchLenses(userId);
  const target = list.find((l) => l.id === lensId);
  if (!target) throw Object.assign(new Error('找不到该评分视角'), { status: 404 });
  if (!target.isBuiltin) {
    throw Object.assign(new Error('仅内置评分视角支持重置默认参数'), { status: 400 });
  }
  const preset = BUILTIN_MATCH_LENSES.find((p) => builtinId(userId, p.idSuffix) === target.id);
  if (!preset) {
    throw Object.assign(new Error('未找到对应的内置默认配置'), { status: 404 });
  }

  const now = new Date();
  await db
    .update(careerMatchLenses)
    .set({
      name: preset.name,
      description: preset.description,
      weights: preset.weights,
      directionBoost: preset.directionBoost,
      preferenceOverrides: preset.preferenceOverrides,
      updatedAt: now,
    })
    .where(and(eq(careerMatchLenses.id, target.id), eq(careerMatchLenses.userId, userId)));

  const updated = await listMatchLenses(userId);
  return updated.find((l) => l.id === target.id)!;
}
