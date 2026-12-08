import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { createSingleMaterial, listReferenceMaterials } from '@/lib/career/materials';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const sp = request.nextUrl.searchParams;
    const data = await listReferenceMaterials(userId, {
      search: sp.get('search') ?? undefined,
      track: sp.get('track') ?? undefined,
      sourceGroup: sp.get('sourceGroup') ?? undefined,
      status: sp.get('status') ?? undefined,
      limit: sp.get('limit') ? Number(sp.get('limit')) : undefined,
      includeLinked: sp.get('includeLinked') === '1',
      offset: sp.get('offset') ? Number(sp.get('offset')) : undefined,
    });
    return NextResponse.json(data);
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const created = await createSingleMaterial(userId, {
      title: typeof body.title === 'string' ? body.title : '',
      summary: typeof body.summary === 'string' ? body.summary : '',
      category: typeof body.category === 'string' ? body.category : '',
      sourceGroup: typeof body.sourceGroup === 'string' ? body.sourceGroup : '',
      org: typeof body.org === 'string' ? body.org : '',
      pmTracks: Array.isArray(body.pmTracks) ? body.pmTracks.map(String) : undefined,
      domains: Array.isArray(body.domains) ? body.domains.map(String) : undefined,
      relPath: typeof body.relPath === 'string' ? body.relPath : '',
      contentSnippet: typeof body.contentSnippet === 'string' ? body.contentSnippet : '',
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
