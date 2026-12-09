import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { updateDraftAgentPrefs } from '@/lib/career/service';
import type { LockedResumeItem, SynthesisScaleId } from '@/lib/career/types';

export const dynamic = 'force-dynamic';

const VALID_LOCK_SECTIONS = new Set(['summary', 'work_experience', 'projects', 'skills']);

function sanitizeLockedItems(raw: unknown): LockedResumeItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const dedup = new Map<string, LockedResumeItem>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const key = typeof r.key === 'string' ? r.key.trim().slice(0, 120) : '';
    const sectionType = typeof r.sectionType === 'string' && VALID_LOCK_SECTIONS.has(r.sectionType)
      ? (r.sectionType as LockedResumeItem['sectionType'])
      : null;
    const textSnapshot = typeof r.textSnapshot === 'string' ? r.textSnapshot.trim().slice(0, 2000) : '';
    if (!key || !sectionType || !textSnapshot) continue;
    dedup.set(key, {
      key,
      sectionType,
      groupLabel: typeof r.groupLabel === 'string' ? r.groupLabel.trim().slice(0, 160) : '',
      ...(typeof r.anchorId === 'string' && r.anchorId.trim() ? { anchorId: r.anchorId.trim() } : {}),
      ...(typeof r.bulletIndex === 'number' && Number.isFinite(r.bulletIndex)
        ? { bulletIndex: Math.max(0, Math.floor(r.bulletIndex)) }
        : {}),
      textSnapshot,
      lockedAt:
        typeof r.lockedAt === 'string' && r.lockedAt.trim()
          ? r.lockedAt.trim()
          : new Date().toISOString(),
    });
  }
  return Array.from(dedup.values()).slice(0, 60);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      synthesisScaleId?: unknown;
      promptPackId?: unknown;
      pinnedMaterialIds?: unknown;
      lockedItems?: unknown;
    };

    const synthesisScaleId: SynthesisScaleId | undefined =
      typeof body.synthesisScaleId === 'string' && body.synthesisScaleId.trim()
        ? (body.synthesisScaleId.trim() as SynthesisScaleId)
        : undefined;

    const promptPackId =
      typeof body.promptPackId === 'string' && body.promptPackId.trim()
        ? body.promptPackId.trim().slice(0, 64)
        : undefined;

    const pinnedMaterialIds = Array.isArray(body.pinnedMaterialIds)
      ? Array.from(
          new Set(
            body.pinnedMaterialIds
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim()),
          ),
        ).slice(0, 8)
      : undefined;

    const lockedItems = sanitizeLockedItems(body.lockedItems);

    const updatedDraft = await updateDraftAgentPrefs(userId, id, {
      ...(synthesisScaleId !== undefined ? { synthesisScaleId } : {}),
      ...(promptPackId !== undefined ? { promptPackId } : {}),
      ...(pinnedMaterialIds !== undefined ? { pinnedMaterialIds } : {}),
      ...(lockedItems !== undefined ? { lockedItems } : {}),
    });

    return NextResponse.json({
      draft: updatedDraft,
      agentSession: updatedDraft.overrides.agentSession,
      lockedItems: updatedDraft.overrides.lockedItems ?? [],
    });
  } catch (error) {
    return failure(error);
  }
}
