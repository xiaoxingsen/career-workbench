import { and, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { interviewSessions } from '@/lib/db/schema';
import { careerApplications, careerDrafts, careerFinals, careerJobs } from '@/lib/db/schema-career';
import { createApplication, normalizeDebrief, updateApplication } from './applications';
import { upsertSkillGrowth } from './growth';

export interface LinkedInterviewContext {
  linked: boolean;
  jobId?: string;
  company?: string;
  title?: string;
  draftId?: string | null;
  finalId?: string | null;
  returnHref?: string;
}

export async function resolveInterviewJobContext(userId: string, sessionId: string): Promise<LinkedInterviewContext> {
  await dbReady;
  const [session] = await db
    .select()
    .from(interviewSessions)
    .where(and(eq(interviewSessions.id, sessionId), eq(interviewSessions.userId, userId)))
    .limit(1);
  if (!session) return { linked: false };

  let jobId: string | null = null;
  let draftId: string | null = null;
  let finalId: string | null = session.careerFinalId ?? null;

  if (session.careerFinalId) {
    const [finalRow] = await db
      .select({ id: careerFinals.id, jobId: careerFinals.jobId, draftId: careerFinals.draftId })
      .from(careerFinals)
      .where(and(eq(careerFinals.id, session.careerFinalId), eq(careerFinals.userId, userId)))
      .limit(1);
    if (finalRow) {
      jobId = finalRow.jobId;
      draftId = finalRow.draftId;
      finalId = finalRow.id;
    }
  } else if (session.resumeId) {
    const [draftRow] = await db
      .select({ id: careerDrafts.id, jobId: careerDrafts.jobId })
      .from(careerDrafts)
      .where(and(eq(careerDrafts.resumeId, session.resumeId), eq(careerDrafts.userId, userId)))
      .orderBy(desc(careerDrafts.version))
      .limit(1);
    if (draftRow) {
      jobId = draftRow.jobId;
      draftId = draftRow.id;
    }
  }

  if (!jobId) return { linked: false };

  const [jobRow] = await db
    .select({ id: careerJobs.id, company: careerJobs.company, title: careerJobs.title })
    .from(careerJobs)
    .where(and(eq(careerJobs.id, jobId), eq(careerJobs.userId, userId)))
    .limit(1);
  if (!jobRow) return { linked: false };

  if (!draftId) {
    const [latestDraft] = await db
      .select({ id: careerDrafts.id })
      .from(careerDrafts)
      .where(and(eq(careerDrafts.jobId, jobId), eq(careerDrafts.userId, userId)))
      .orderBy(desc(careerDrafts.version))
      .limit(1);
    draftId = latestDraft?.id ?? null;
  }

  return {
    linked: true,
    jobId: jobRow.id,
    company: jobRow.company,
    title: jobRow.title,
    draftId,
    finalId,
    returnHref: draftId ? `/career/jobs/${draftId}` : `/career/new?jobId=${jobRow.id}`,
  };
}

export async function syncInterviewDebriefToWorkbench(
  userId: string,
  input: {
    sessionId: string;
    weakPoints?: string[];
    missingSkills?: string[];
    reflections?: string;
  },
) {
  const ctx = await resolveInterviewJobContext(userId, input.sessionId);
  if (!ctx.linked || !ctx.jobId) {
    throw Object.assign(new Error('该模拟面试未关联工作台目标岗位'), { status: 404 });
  }

  const weakPoints = (input.weakPoints ?? []).map((s) => s.trim()).filter(Boolean);
  const missingSkills = (input.missingSkills ?? []).map((s) => s.trim()).filter(Boolean);
  const reflections = (input.reflections ?? '').trim();

  const [existingApp] = await db
    .select()
    .from(careerApplications)
    .where(and(eq(careerApplications.jobId, ctx.jobId), eq(careerApplications.userId, userId)))
    .limit(1);

  let applicationId: string;
  if (existingApp) {
    const prev = normalizeDebrief(existingApp.debrief);
    const mergedWeak = Array.from(new Set([...prev.weakPoints, ...weakPoints]));
    const mergedSkills = Array.from(new Set([...prev.missingSkills, ...missingSkills]));
    const mergedReflections = reflections
      ? prev.reflections
        ? prev.reflections.includes(reflections)
          ? prev.reflections
          : `${prev.reflections}\n${reflections}`
        : reflections
      : prev.reflections;
    const updated = await updateApplication(userId, existingApp.id, {
      debrief: {
        weakPoints: mergedWeak,
        missingSkills: mergedSkills,
        reflections: mergedReflections,
      },
    });
    applicationId = updated.id;
  } else {
    const created = await createApplication(userId, {
      jobId: ctx.jobId,
      finalId: null,
      confirmAttachmentSent: false,
      status: 'pending',
      notes: '来源：模拟面试复盘同步',
      debrief: {
        weakPoints,
        missingSkills,
        reflections,
      },
    });
    applicationId = created.id;
  }

  let skillsAdded = 0;
  for (const skillName of missingSkills) {
    await upsertSkillGrowth(userId, {
      skillName,
      sourceType: 'interview',
      targetJobIds: [ctx.jobId],
    });
    skillsAdded += 1;
  }

  return { applicationId, skillsAdded, jobId: ctx.jobId };
}
