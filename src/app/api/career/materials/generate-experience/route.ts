import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { generateExperienceFromMaterials } from '@/lib/career/optimizer/material-experience';
import { getDraft, getJob } from '@/lib/career/service';
import type { RewriteDepth } from '@/lib/career/types';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const body = (await request.json().catch(() => ({}))) as {
      materialIds?: unknown;
      section?: unknown;
      orgHint?: unknown;
      roleHint?: unknown;
      periodHint?: unknown;
      draftId?: unknown;
      jdText?: unknown;
      jobLabel?: unknown;
      rewriteDepth?: unknown;
      bulletCount?: unknown;
      customInstruction?: unknown;
      promptPackId?: unknown;
      directionKey?: unknown;
      allowLocalFallback?: unknown;
    };

    const materialIds = Array.isArray(body.materialIds)
      ? body.materialIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const section = body.section === '工作经历' ? '工作经历' : '项目经历';
    const rewriteDepth: RewriteDepth =
      body.rewriteDepth === 'faithful' || body.rewriteDepth === 'elevate' ? body.rewriteDepth : 'enrich';

    let jdText = typeof body.jdText === 'string' ? body.jdText : undefined;
    let jobLabel = typeof body.jobLabel === 'string' ? body.jobLabel : undefined;
    if (typeof body.draftId === 'string' && body.draftId.trim()) {
      const draft = await getDraft(userId, body.draftId.trim());
      if (draft) {
        const job = await getJob(userId, draft.jobId);
        if (job) {
          jdText = jdText ?? job.jd;
          jobLabel = jobLabel ?? `${job.company} · ${job.title}`;
        }
      }
    }

    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;

    const result = await generateExperienceFromMaterials({
      userId,
      model,
      materialIds,
      section,
      orgHint: typeof body.orgHint === 'string' ? body.orgHint : undefined,
      roleHint: typeof body.roleHint === 'string' ? body.roleHint : undefined,
      periodHint: typeof body.periodHint === 'string' ? body.periodHint : undefined,
      jdText,
      jobLabel,
      rewriteDepth,
      bulletCount: typeof body.bulletCount === 'number' ? body.bulletCount : undefined,
      customInstruction: typeof body.customInstruction === 'string' ? body.customInstruction : undefined,
      promptPackId: typeof body.promptPackId === 'string' ? body.promptPackId : undefined,
      directionKey: typeof body.directionKey === 'string' ? body.directionKey : undefined,
      allowLocalFallback: body.allowLocalFallback === true,
    });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
