import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  getCareerProfile,
  refineCareerProfileWithAI,
} from '@/lib/career/matching/profile';
import { saveCareerProfileWithCascade } from '@/lib/career/matching/profile-cascade';
import type {
  CareerProfileCascadeOptions,
  CareerProfileStored,
} from '@/lib/career/matching/types';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await getCareerProfile(userId));
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const raw = (await request.json().catch(() => ({}))) as Partial<CareerProfileStored> & {
      _cascade?: CareerProfileCascadeOptions;
    };
    const { _cascade, ...profilePatch } = raw;
    return NextResponse.json(await saveCareerProfileWithCascade(userId, profilePatch, _cascade));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as { action?: string };
    if (body.action && body.action !== 'ai_refine') {
      return NextResponse.json({ error: '不支持的操作类型' }, { status: 400 });
    }
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    return NextResponse.json(await refineCareerProfileWithAI(userId, model));
  } catch (error) {
    return failure(error);
  }
}
