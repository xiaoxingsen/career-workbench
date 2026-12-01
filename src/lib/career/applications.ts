import { and, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerApplications, careerDrafts, careerFinals, careerJobs } from '@/lib/db/schema-career';

export type ApplicationStatus =
  | 'pending'
  | 'applied'
  | 'screening'
  | 'interview_1'
  | 'interview_2'
  | 'hr'
  | 'offer'
  | 'closed';

export const APPLICATION_STATUSES: Array<{ value: ApplicationStatus; label: string }> = [
  { value: 'pending', label: '待投递' },
  { value: 'applied', label: '已投递' },
  { value: 'screening', label: '筛选 / 测评' },
  { value: 'interview_1', label: '一面' },
  { value: 'interview_2', label: '二面 / 复试' },
  { value: 'hr', label: 'HR 面' },
  { value: 'offer', label: '已获 Offer' },
  { value: 'closed', label: '暂未通过 / 已结束' },
];

export interface ApplicationDebrief {
  weakPoints: string[];
  missingSkills: string[];
  reflections: string;
}

export interface ApplicationView {
  id: string;
  userId: string;
  jobId: string;
  finalId: string | null;
  company: string;
  title: string;
  jobLink: string;
  status: ApplicationStatus;
  appliedAt: string | null;
  notes: string;
  debrief: ApplicationDebrief;
  latestDraftId: string | null;
  finalVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export type ApplicationFunnel = Record<ApplicationStatus, number> & { total: number };

const VALID_STATUSES = new Set<ApplicationStatus>(APPLICATION_STATUSES.map((s) => s.value));

function parseStatus(raw: unknown): ApplicationStatus {
  if (typeof raw === 'string' && VALID_STATUSES.has(raw as ApplicationStatus)) {
    return raw as ApplicationStatus;
  }
  return 'pending';
}

function cleanStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

export function normalizeDebrief(raw: unknown): ApplicationDebrief {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    weakPoints: cleanStringList(obj.weakPoints),
    missingSkills: cleanStringList(obj.missingSkills),
    reflections: typeof obj.reflections === 'string' ? obj.reflections : '',
  };
}

export function computeFunnel(items: Array<{ status: ApplicationStatus }>): ApplicationFunnel {
  const funnel: ApplicationFunnel = {
    pending: 0,
    applied: 0,
    screening: 0,
    interview_1: 0,
    interview_2: 0,
    hr: 0,
    offer: 0,
    closed: 0,
    total: items.length,
  };
  for (const item of items) {
    if (item.status in funnel) {
      funnel[item.status] += 1;
    }
  }
  return funnel;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  const parsed = new Date(value as string | number);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

export async function listApplications(userId: string) {
  await dbReady;
  const [apps, jobs, drafts, finals] = await Promise.all([
    db.select().from(careerApplications).where(eq(careerApplications.userId, userId)).orderBy(desc(careerApplications.updatedAt)),
    db.select().from(careerJobs).where(eq(careerJobs.userId, userId)).orderBy(desc(careerJobs.updatedAt)),
    db.select().from(careerDrafts).where(eq(careerDrafts.userId, userId)).orderBy(desc(careerDrafts.updatedAt)),
    db.select().from(careerFinals).where(eq(careerFinals.userId, userId)).orderBy(desc(careerFinals.version)),
  ]);

  const jobById = new Map<string, { id: string; company: string; title: string; link: string }>(
    jobs.map((j: { id: string; company: string; title: string; link: string }) => [j.id, j]),
  );
  const latestDraftByJob = new Map<string, string>();
  for (const d of drafts as Array<{ id: string; jobId: string }>) {
    if (!latestDraftByJob.has(d.jobId)) latestDraftByJob.set(d.jobId, d.id);
  }
  const finalById = new Map<string, { id: string; jobId: string; version: number }>();
  const latestFinalByJob = new Map<string, { id: string; version: number }>();
  for (const f of finals as Array<{ id: string; jobId: string; version: number }>) {
    finalById.set(f.id, f);
    if (!latestFinalByJob.has(f.jobId)) latestFinalByJob.set(f.jobId, { id: f.id, version: f.version });
  }

  const items: ApplicationView[] = apps.map((row: Record<string, unknown>) => {
    const job = jobById.get(String(row.jobId));
    const finalId = typeof row.finalId === 'string' && row.finalId ? row.finalId : null;
    const finalRow = finalId ? finalById.get(finalId) : undefined;
    return {
      id: String(row.id),
      userId: String(row.userId),
      jobId: String(row.jobId),
      finalId,
      company: job?.company ?? '未知公司',
      title: job?.title ?? '未知岗位',
      jobLink: job?.link ?? '',
      status: parseStatus(row.status),
      appliedAt: toIso(row.appliedAt),
      notes: typeof row.notes === 'string' ? row.notes : '',
      debrief: normalizeDebrief(row.debrief),
      latestDraftId: latestDraftByJob.get(String(row.jobId)) ?? null,
      finalVersion: finalRow?.version ?? null,
      createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
      updatedAt: toIso(row.updatedAt) ?? new Date().toISOString(),
    };
  });

  const jobOptions = (jobs as Array<{ id: string; company: string; title: string; link: string }>).map((j) => ({
    jobId: j.id,
    company: j.company,
    title: j.title,
    link: j.link ?? '',
    latestDraftId: latestDraftByJob.get(j.id) ?? null,
    latestFinalId: latestFinalByJob.get(j.id)?.id ?? null,
    finals: (finals as Array<{ id: string; jobId: string; version: number }>)
      .filter((f) => f.jobId === j.id)
      .map((f) => ({ id: f.id, version: f.version })),
  }));

  return {
    items,
    funnel: computeFunnel(items),
    jobs: jobOptions,
  };
}

export async function createApplication(
  userId: string,
  input: {
    jobId: string;
    finalId?: string | null;
    status?: ApplicationStatus;
    appliedAt?: string | null;
    notes?: string;
    debrief?: Partial<ApplicationDebrief>;
  },
): Promise<ApplicationView> {
  await dbReady;
  const [job] = await db
    .select()
    .from(careerJobs)
    .where(and(eq(careerJobs.id, input.jobId), eq(careerJobs.userId, userId)))
    .limit(1);
  if (!job) {
    throw Object.assign(new Error('找不到对应的目标岗位'), { status: 404 });
  }

  let finalId: string | null = input.finalId ?? null;
  if (finalId) {
    const [finalRow] = await db
      .select()
      .from(careerFinals)
      .where(and(eq(careerFinals.id, finalId), eq(careerFinals.userId, userId)))
      .limit(1);
    if (!finalRow) finalId = null;
  }

  const now = new Date();
  const status = parseStatus(input.status);
  const appliedAtDate = input.appliedAt
    ? new Date(input.appliedAt)
    : status !== 'pending'
      ? now
      : null;

  const [inserted] = await db
    .insert(careerApplications)
    .values({
      userId,
      jobId: job.id,
      finalId,
      status,
      appliedAt: appliedAtDate && Number.isFinite(appliedAtDate.getTime()) ? appliedAtDate : null,
      notes: typeof input.notes === 'string' ? input.notes : '',
      debrief: normalizeDebrief(input.debrief),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const listing = await listApplications(userId);
  const found = listing.items.find((item) => item.id === inserted.id);
  if (!found) {
    throw new Error('创建投递记录失败');
  }
  return found;
}

export async function updateApplication(
  userId: string,
  id: string,
  patch: {
    finalId?: string | null;
    status?: ApplicationStatus;
    appliedAt?: string | null;
    notes?: string;
    debrief?: Partial<ApplicationDebrief>;
  },
): Promise<ApplicationView> {
  await dbReady;
  const [existing] = await db
    .select()
    .from(careerApplications)
    .where(and(eq(careerApplications.id, id), eq(careerApplications.userId, userId)))
    .limit(1);
  if (!existing) {
    throw Object.assign(new Error('投递记录不存在'), { status: 404 });
  }

  const nextStatus = patch.status !== undefined ? parseStatus(patch.status) : parseStatus(existing.status);
  let nextAppliedAt: Date | null = existing.appliedAt ? new Date(existing.appliedAt) : null;
  if (patch.appliedAt !== undefined) {
    if (!patch.appliedAt) {
      nextAppliedAt = null;
    } else {
      const parsed = new Date(patch.appliedAt);
      if (Number.isFinite(parsed.getTime())) nextAppliedAt = parsed;
    }
  } else if (patch.status !== undefined && patch.status !== 'pending' && !nextAppliedAt) {
    nextAppliedAt = new Date();
  }

  let nextFinalId = existing.finalId as string | null;
  if (patch.finalId !== undefined) {
    if (!patch.finalId) {
      nextFinalId = null;
    } else {
      const [finalRow] = await db
        .select()
        .from(careerFinals)
        .where(and(eq(careerFinals.id, patch.finalId), eq(careerFinals.userId, userId)))
        .limit(1);
      nextFinalId = finalRow ? finalRow.id : null;
    }
  }

  const prevDebrief = normalizeDebrief(existing.debrief);
  const nextDebrief = patch.debrief
    ? normalizeDebrief({
        weakPoints: patch.debrief.weakPoints ?? prevDebrief.weakPoints,
        missingSkills: patch.debrief.missingSkills ?? prevDebrief.missingSkills,
        reflections: patch.debrief.reflections ?? prevDebrief.reflections,
      })
    : prevDebrief;

  await db
    .update(careerApplications)
    .set({
      finalId: nextFinalId,
      status: nextStatus,
      appliedAt: nextAppliedAt,
      notes: patch.notes !== undefined ? String(patch.notes) : existing.notes,
      debrief: nextDebrief,
      updatedAt: new Date(),
    })
    .where(and(eq(careerApplications.id, id), eq(careerApplications.userId, userId)));

  const listing = await listApplications(userId);
  const found = listing.items.find((item) => item.id === id);
  if (!found) {
    throw Object.assign(new Error('投递记录不存在'), { status: 404 });
  }
  return found;
}

export async function deleteApplication(userId: string, id: string): Promise<void> {
  await dbReady;
  await db
    .delete(careerApplications)
    .where(and(eq(careerApplications.id, id), eq(careerApplications.userId, userId)));
}
