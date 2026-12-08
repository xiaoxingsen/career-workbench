import { and, count, desc, eq, ne } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerApplications, careerDiscoveredJobs, careerDiscoverySettings, careerJobs, careerMasterRevisions } from '@/lib/db/schema-career';
import { listTargetDirections } from './materials';
import { normalizeCareerProfileStored, resolvePrimaryDirectionKey } from './matching/profile';
import type { Fact } from './types';

export interface NavigationSummary {
  pendingFacts: number;
  activeFacts: number;
  activeApplications: number;
  profileConfigured: boolean;
  hasJobs: boolean;
}

/** Read the labels and badges for the workspace without loading resume histories or the application ledger. */
export async function getNavigationSummary(userId: string): Promise<NavigationSummary> {
  await dbReady;
  const [master, applications, settings, directions, jobs, discovered] = await Promise.all([
    db.select({ facts: careerMasterRevisions.facts }).from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId)).orderBy(desc(careerMasterRevisions.revision)).limit(1),
    db.select({ total: count() }).from(careerApplications)
      .where(and(eq(careerApplications.userId, userId), ne(careerApplications.status, 'closed'))),
    db.select({ profile: careerDiscoverySettings.careerProfile }).from(careerDiscoverySettings)
      .where(eq(careerDiscoverySettings.userId, userId)).limit(1),
    listTargetDirections(userId),
    db.select({ id: careerJobs.id }).from(careerJobs).where(eq(careerJobs.userId, userId)).limit(1),
    db.select({ id: careerDiscoveredJobs.id }).from(careerDiscoveredJobs).where(eq(careerDiscoveredJobs.userId, userId)).limit(1),
  ]);
  const stored = normalizeCareerProfileStored(settings[0]?.profile);
  const primaryKey = resolvePrimaryDirectionKey(stored, directions);
  const facts = (master[0]?.facts ?? []) as Fact[];
  return {
    pendingFacts: facts.filter((f) => !f.archived && (!f.confirmed || f.provisional)).length,
    activeApplications: applications[0].total,
    activeFacts: facts.filter((f) => !f.archived).length,
    profileConfigured: Boolean(stored.headline || primaryKey || stored.preferredCities.length),
    hasJobs: jobs.length > 0 || discovered.length > 0,
  };
}
