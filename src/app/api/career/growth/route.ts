import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  listSkillGrowth,
  upsertSkillGrowth,
  type SkillGrowthSource,
  type SkillGrowthStatus,
} from '@/lib/career/growth';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const jobIdsParam = request.nextUrl.searchParams.get('jobIds');
    const filterJobIds = jobIdsParam
      ? jobIdsParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const includeParam = request.nextUrl.searchParams.get('includeDiscovered');
    const includeDiscovered = includeParam !== '0' && includeParam !== 'false';
    return NextResponse.json(await listSkillGrowth(userId, filterJobIds, { includeDiscovered }));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    const saved = await upsertSkillGrowth(
      userId,
      {
        id: typeof body.id === 'string' ? body.id : undefined,
        skillName: String(body.skillName ?? ''),
        sourceType: typeof body.sourceType === 'string' ? (body.sourceType as SkillGrowthSource) : undefined,
        targetJobIds: Array.isArray(body.targetJobIds) ? body.targetJobIds.map(String) : undefined,
        status: typeof body.status === 'string' ? (body.status as SkillGrowthStatus) : undefined,
        learningPlan: typeof body.learningPlan === 'string' ? body.learningPlan : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        generatePlan: body.generatePlan === true,
      },
      model,
    );
    return NextResponse.json(saved, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
