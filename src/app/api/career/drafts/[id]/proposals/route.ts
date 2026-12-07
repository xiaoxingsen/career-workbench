import { NextRequest, NextResponse } from 'next/server';
import { extractAIConfig, getModel, isLocalBaseURL } from '@/lib/ai/provider';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** Generates human-reviewed AI rewrite proposals (batch, single-bullet styled, or skill fusion). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      mode?: 'batch' | 'single' | 'skill_fusion';
      factId?: string;
      factIds?: string[];
      style?: 'clear' | 'quantify' | 'star' | 'jd';
      rewriteDepth?: 'faithful' | 'enrich' | 'elevate';
      deepReview?: boolean;
      skillName?: string;
      learnedText?: string;
      promptPackId?: string;
      customInstruction?: string;
      directionId?: string;
      contextFactIds?: string[];
      materialIds?: string[];
      includeGlobalSkeleton?: boolean;
      autoRetryOnSevereRisk?: boolean;
      previewPromptOnly?: boolean;
    };
    const config = extractAIConfig(request);
    const model = config.apiKey || isLocalBaseURL(config.baseURL) ? getModel(config) : undefined;
    const result = await service.generateDraftProposals(
      userId,
      id,
      {
        mode: body.mode ?? 'batch',
        factId: body.factId,
        factIds: Array.isArray(body.factIds) ? body.factIds.map(String) : undefined,
        style: body.style,
        rewriteDepth:
          body.rewriteDepth === 'enrich' || body.rewriteDepth === 'elevate' ? body.rewriteDepth : undefined,
        deepReview: typeof body.deepReview === 'boolean' ? body.deepReview : undefined,
        skillName: body.skillName,
        learnedText: body.learnedText,
        promptPackId: body.promptPackId,
        customInstruction: body.customInstruction,
        directionId: body.directionId,
        contextFactIds: Array.isArray(body.contextFactIds) ? body.contextFactIds : undefined,
        materialIds: Array.isArray(body.materialIds) ? body.materialIds : undefined,
        includeGlobalSkeleton: typeof body.includeGlobalSkeleton === 'boolean' ? body.includeGlobalSkeleton : undefined,
        autoRetryOnSevereRisk: typeof body.autoRetryOnSevereRisk === 'boolean' ? body.autoRetryOnSevereRisk : undefined,
        previewPromptOnly: body.previewPromptOnly === true,
      },
      model,
    );
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}

/** Accepts, edits-and-accepts, or rejects a single AI rewrite proposal. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const body = (await request.json()) as {
      proposalId?: string;
      action?: 'accept' | 'edit' | 'reject';
      editedText?: string;
      confirmRisk?: boolean;
      expectedRevision?: number;
    };
    if (!body.proposalId || !body.action) {
      return NextResponse.json({ error: '缺少 proposalId 或 action' }, { status: 400 });
    }
    const updated = await service.decideDraftProposal(userId, id, {
      proposalId: body.proposalId,
      action: body.action,
      editedText: body.editedText,
      confirmRisk: body.confirmRisk === true,
      expectedRevision: typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined,
    });
    return NextResponse.json(updated);
  } catch (error) {
    return failure(error);
  }
}
