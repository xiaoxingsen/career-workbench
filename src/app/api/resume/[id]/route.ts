import { NextRequest, NextResponse } from 'next/server';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import * as service from '@/lib/career/service';
import { resolveUser, getUserIdFromRequest } from '@/lib/auth/helpers';
import { failure } from '@/lib/career/http';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const fingerprint = getUserIdFromRequest(request);
    const user = await resolveUser(fingerprint);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const resume = await resumeRepository.findById(id);
    if (!resume) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (resume.userId !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // A career draft's résumé must hand out the draft's revision, so the full
    // editor saves with the same token the per-sentence editor uses.
    const revision = await service.draftRevisionOf(user.id, id).catch(() => null);
    return NextResponse.json(revision === null ? resume : { ...resume, revision });
  } catch (error) {
    console.error('GET /api/resume/[id] error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const fingerprint = getUserIdFromRequest(request);
    const user = await resolveUser(fingerprint);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const resume = await resumeRepository.findById(id);
    if (!resume) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (resume.userId !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await request.json();
    const { title, template, themeConfig, sections } = body;
    const resumePatch = {
      ...(title ? { title } : {}),
      ...(template ? { template } : {}),
      ...(themeConfig ? { themeConfig } : {}),
    };

    // Sync sections: create new, update existing, delete removed
    if (sections && Array.isArray(sections)) {
      // A career draft is saved through the draft pipeline: comparing the
      // version, replacing the sections, folding the wording back into the
      // draft's edits and bumping the token all happen in one transaction.
      // Writing the sections on their own first is what let the per-sentence
      // editor rebuild from stale text and lose an edited email.
      const saved = await service.saveEditorSections(
        user.id,
        id,
        sections as never,
        typeof body?.expectedRevision === 'number' ? body.expectedRevision : undefined,
        resumePatch,
      );
      if (saved) {
        const stored = await resumeRepository.findById(id);
        return NextResponse.json({ ...stored, updatedAt: saved.updatedAt, revision: saved.revision, synced: saved.synced });
      }
      // Not a career draft: fall through to the plain résumé writes below.
      if (title || template || themeConfig) {
        await resumeRepository.update(id, resumePatch);
      }

      const existingSections = resume.sections || [];
      const existingIds = new Set(existingSections.map((s: any) => s.id));
      const incomingIds = new Set(sections.map((s: any) => s.id));

      // Delete sections that were removed by the user
      for (const existing of existingSections) {
        if (!incomingIds.has(existing.id)) {
          await resumeRepository.deleteSection(existing.id);
        }
      }

      for (const section of sections) {
        if (existingIds.has(section.id)) {
          // Update existing section
          await resumeRepository.updateSection(section.id, {
            title: section.title,
            sortOrder: section.sortOrder,
            visible: section.visible,
            content: section.content,
          });
        } else {
          // Create new section added by the user
          await resumeRepository.createSection({
            id: section.id,
            resumeId: id,
            type: section.type,
            title: section.title,
            sortOrder: section.sortOrder,
            visible: section.visible,
            content: section.content,
          });
        }
      }
    }

    const updated = await resumeRepository.findById(id);
    return NextResponse.json(updated);
  } catch (error) {
    console.error('PUT /api/resume/[id] error:', error);
    // A revision mismatch is a conflict carrying the revision to reload, not a
    // 500 the toolbar could mistake for a stored save.
    return failure(error);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const fingerprint = getUserIdFromRequest(request);
    const user = await resolveUser(fingerprint);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const resume = await resumeRepository.findById(id);
    if (!resume) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (resume.userId !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    await resumeRepository.delete(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/resume/[id] error:', error);
    // A revision mismatch is a conflict with the revision the client must reload,
    // not a 500 that the toolbar could mistake for a stored save.
    return failure(error);
  }
}
