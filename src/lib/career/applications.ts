import { and, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerApplications,
  careerDiscoveredJobs,
  careerDrafts,
  careerFinals,
  careerJobs,
} from '@/lib/db/schema-career';
import type { StretchLedgerEntry } from './types';

export type ApplicationStatus =
  | 'pending'
  | 'greeted'
  | 'platform_resume'
  | 'attachment_sent'
  | 'applied'
  | 'screening'
  | 'interview_1'
  | 'interview_2'
  | 'hr'
  | 'offer'
  | 'closed';

export const APPLICATION_STATUSES: Array<{ value: ApplicationStatus; label: string }> = [
  { value: 'pending', label: '待投递' },
  { value: 'greeted', label: '已打招呼' },
  { value: 'platform_resume', label: '已发平台简历' },
  { value: 'attachment_sent', label: '已发附件' },
  { value: 'screening', label: '筛选 / 测评' },
  { value: 'interview_1', label: '一面' },
  { value: 'interview_2', label: '二面 / 复试' },
  { value: 'hr', label: 'HR 面' },
  { value: 'offer', label: '已获 Offer' },
  { value: 'closed', label: '已结束' },
];

/** Only these statuses represent an actual résumé submission (greeted / pending / closed do NOT). */
export const RESUME_SUBMITTED_STATUSES = new Set<ApplicationStatus>([
  'platform_resume',
  'attachment_sent',
  'applied',
  'screening',
  'interview_1',
  'interview_2',
  'hr',
  'offer',
]);

export interface ApplicationDebrief {
  weakPoints: string[];
  missingSkills: string[];
  reflections: string;
  nextActionAt?: string | null;
  nextActionNote?: string;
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
  stretchLedger: StretchLedgerEntry[];
  availableFinals: Array<{ id: string; version: number }>;
  createdAt: string;
  updatedAt: string;
}

export type ApplicationFunnel = Record<ApplicationStatus, number> & { total: number };

const VALID_STATUSES = new Set<ApplicationStatus>([...APPLICATION_STATUSES.map((s) => s.value), 'applied']);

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
  const nextActionAt =
    typeof obj.nextActionAt === 'string' && obj.nextActionAt.trim()
      ? obj.nextActionAt.trim()
      : null;
  const nextActionNote =
    typeof obj.nextActionNote === 'string' ? obj.nextActionNote.trim() : '';
  return {
    weakPoints: cleanStringList(obj.weakPoints),
    missingSkills: cleanStringList(obj.missingSkills),
    reflections: typeof obj.reflections === 'string' ? obj.reflections : '',
    ...(nextActionAt ? { nextActionAt } : {}),
    ...(nextActionNote ? { nextActionNote } : {}),
  };
}

async function syncLinkedDiscoveryStatus(
  userId: string,
  jobId: string,
  status: ApplicationStatus | null,
): Promise<void> {
  try {
    const linked = await db
      .select({ id: careerDiscoveredJobs.id, status: careerDiscoveredJobs.status })
      .from(careerDiscoveredJobs)
      .where(and(eq(careerDiscoveredJobs.userId, userId), eq(careerDiscoveredJobs.linkedJobId, jobId)));
    if (linked.length === 0) return;

    const now = new Date();
    for (const row of linked as Array<{ id: string; status: string }>) {
      let nextDiscStatus: string | null = null;
      if (status === null) {
        if (row.status === 'applied' || row.status === 'greeted') {
          nextDiscStatus = 'imported';
        }
      } else if (status === 'pending') {
        nextDiscStatus = 'imported';
      } else if (status === 'greeted') {
        nextDiscStatus = 'greeted';
      } else if (RESUME_SUBMITTED_STATUSES.has(status) || status === 'closed') {
        nextDiscStatus = 'applied';
      }
      if (nextDiscStatus && nextDiscStatus !== row.status) {
        await db
          .update(careerDiscoveredJobs)
          .set({ status: nextDiscStatus as typeof careerDiscoveredJobs.$inferInsert['status'], updatedAt: now })
          .where(eq(careerDiscoveredJobs.id, row.id));
      }
    }
  } catch {
    // Non-fatal: keep application mutation resilient
  }
}

export function computeFunnel(items: Array<{ status: ApplicationStatus }>): ApplicationFunnel {
  const funnel: ApplicationFunnel = {
    pending: 0,
    greeted: 0,
    platform_resume: 0,
    attachment_sent: 0,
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
  const finalById = new Map<string, { id: string; jobId: string; version: number; stretchLedger: StretchLedgerEntry[] }>();
  const latestFinalByJob = new Map<string, { id: string; version: number }>();
  for (const f of finals as Array<{ id: string; jobId: string; version: number; content?: { stretchLedger?: StretchLedgerEntry[] } }>) {
    const ledger = Array.isArray(f.content?.stretchLedger) ? f.content.stretchLedger : [];
    finalById.set(f.id, { id: f.id, jobId: f.jobId, version: f.version, stretchLedger: ledger });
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
      stretchLedger: finalRow?.stretchLedger ?? [],
      availableFinals: (finals as Array<{ id: string; jobId: string; version: number }>)
        .filter((f) => f.jobId === String(row.jobId))
        .map((f) => ({ id: f.id, version: f.version })),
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
    confirmAttachmentSent?: boolean;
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

  const now = new Date();
  const status = parseStatus(input.status);
  const canBindFinal = Boolean(input.finalId) && (status === 'attachment_sent' || input.confirmAttachmentSent === true);
  let finalId: string | null = canBindFinal ? (input.finalId ?? null) : null;
  if (finalId) {
    const [finalRow] = await db
      .select()
      .from(careerFinals)
      .where(and(eq(careerFinals.id, finalId), eq(careerFinals.userId, userId)))
      .limit(1);
    if (!finalRow) finalId = null;
  }

  // Only fill appliedAt when a résumé was actually submitted (never for pending, greeted, or closed without applying)
  const appliedAtDate = input.appliedAt
    ? new Date(input.appliedAt)
    : RESUME_SUBMITTED_STATUSES.has(status)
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

  await syncLinkedDiscoveryStatus(userId, job.id, status);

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
    confirmAttachmentSent?: boolean;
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
  } else if (patch.status !== undefined && RESUME_SUBMITTED_STATUSES.has(nextStatus) && !nextAppliedAt) {
    nextAppliedAt = new Date();
  }

  let nextFinalId = existing.finalId as string | null;
  if (patch.finalId !== undefined) {
    if (!patch.finalId) {
      nextFinalId = null;
    } else if (nextStatus === 'attachment_sent' || patch.confirmAttachmentSent === true) {
      const [finalRow] = await db
        .select()
        .from(careerFinals)
        .where(and(eq(careerFinals.id, patch.finalId), eq(careerFinals.userId, userId)))
        .limit(1);
      nextFinalId = finalRow ? finalRow.id : null;
    }
  } else if ((nextStatus === 'pending' || nextStatus === 'greeted' || nextStatus === 'platform_resume') && patch.confirmAttachmentSent !== true) {
    nextFinalId = null;
  }

  const prevDebrief = normalizeDebrief(existing.debrief);
  const nextDebrief = patch.debrief
    ? normalizeDebrief({
        weakPoints: patch.debrief.weakPoints ?? prevDebrief.weakPoints,
        missingSkills: patch.debrief.missingSkills ?? prevDebrief.missingSkills,
        reflections: patch.debrief.reflections ?? prevDebrief.reflections,
        nextActionAt:
          patch.debrief.nextActionAt !== undefined ? patch.debrief.nextActionAt : prevDebrief.nextActionAt,
        nextActionNote:
          patch.debrief.nextActionNote !== undefined ? patch.debrief.nextActionNote : prevDebrief.nextActionNote,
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

  if (patch.status !== undefined) {
    await syncLinkedDiscoveryStatus(userId, String(existing.jobId), nextStatus);
  }

  const listing = await listApplications(userId);
  const found = listing.items.find((item) => item.id === id);
  if (!found) {
    throw Object.assign(new Error('投递记录不存在'), { status: 404 });
  }
  return found;
}

export async function deleteApplication(userId: string, id: string): Promise<void> {
  await dbReady;
  const [existing] = await db
    .select({ jobId: careerApplications.jobId })
    .from(careerApplications)
    .where(and(eq(careerApplications.id, id), eq(careerApplications.userId, userId)))
    .limit(1);
  await db
    .delete(careerApplications)
    .where(and(eq(careerApplications.id, id), eq(careerApplications.userId, userId)));
  if (existing?.jobId) {
    const remaining = await db
      .select({ id: careerApplications.id })
      .from(careerApplications)
      .where(and(eq(careerApplications.jobId, existing.jobId), eq(careerApplications.userId, userId)))
      .limit(1);
    if (remaining.length === 0) {
      await syncLinkedDiscoveryStatus(userId, String(existing.jobId), null);
    }
  }
}
