import {
  getDiscoverySettings,
  listDiscoveredJobs,
  rescoreDiscoveredJobs,
  saveDiscoverySettings,
} from '../discovery';
import { listTargetDirections, upsertTargetDirection } from '../materials';
import { getCareerProfile, saveCareerProfile } from './profile';
import type {
  CareerProfileCascadeOptions,
  CareerProfileSaveResult,
  CareerProfileStored,
  ProfileCascadeReport,
} from './types';

/**
 * Saves the career profile and cascades downstream updates (re-scoring years override,
 * optionally syncing hard filter floors & confirmed direction, and reporting stale AI
 * reviews plus any shortlisted jobs whose default-lens composite dropped significantly).
 */
export async function saveCareerProfileWithCascade(
  userId: string,
  patch: Partial<CareerProfileStored>,
  cascade: CareerProfileCascadeOptions = {},
): Promise<CareerProfileSaveResult> {
  const [prevProfile, beforeListing] = await Promise.all([
    getCareerProfile(userId),
    listDiscoveredJobs(userId),
  ]);

  const beforeShortlisted = new Map<string, number>();
  for (const item of beforeListing.items) {
    if (item.status === 'shortlisted') {
      beforeShortlisted.set(
        item.id,
        item.lensEvaluation?.compositeScore ?? item.matchScore,
      );
    }
  }

  const saved = await saveCareerProfile(userId, patch);

  let rescored = 0;
  if (prevProfile.stored.yearsExperienceOverride !== saved.stored.yearsExperienceOverride) {
    const res = await rescoreDiscoveredJobs(userId, {
      yearsExperienceOverride: saved.stored.yearsExperienceOverride,
    });
    rescored = res.updated;
  }

  let hardRulesSynced = false;
  if (cascade.syncHardRules === true) {
    const currentSettings = await getDiscoverySettings(userId);
    const mergedKeywords = Array.from(
      new Set([
        ...currentSettings.keywordBlacklist,
        ...saved.stored.dealbreakers,
      ]),
    );
    await saveDiscoverySettings(userId, {
      minSalaryK: saved.stored.targetSalaryMinK,
      keywordBlacklist: mergedKeywords,
    });
    hardRulesSynced = true;
  }

  let directionSynced = false;
  if (cascade.syncDirectionConfirm !== false && saved.stored.primaryDirectionKey) {
    const dirs = await listTargetDirections(userId);
    const targetDir = dirs.find((d) => d.key === saved.stored.primaryDirectionKey);
    if (targetDir && (!targetDir.confirmed || !targetDir.enabled)) {
      await upsertTargetDirection(userId, {
        id: targetDir.id,
        confirmed: true,
        enabled: true,
      });
      directionSynced = true;
    }
  }

  const afterListing = await listDiscoveredJobs(userId);
  let staleAiReviews = 0;
  const shortlistedDropped: ProfileCascadeReport['shortlistedDropped'] = [];

  for (const item of afterListing.items) {
    if (item.lensEvaluation?.aiReview?.stale) {
      staleAiReviews += 1;
    }
    if (item.status === 'shortlisted') {
      const before = beforeShortlisted.get(item.id);
      const after = item.lensEvaluation?.compositeScore ?? item.matchScore;
      if (before !== undefined && before - after >= 5) {
        shortlistedDropped.push({
          id: item.id,
          company: item.company,
          title: item.title,
          before,
          after,
        });
      }
    }
  }

  const finalProfile = directionSynced ? await getCareerProfile(userId) : saved;

  return {
    ...finalProfile,
    cascade: {
      rescored,
      hardRulesSynced,
      directionSynced,
      staleAiReviews,
      shortlistedDropped,
    },
  };
}
