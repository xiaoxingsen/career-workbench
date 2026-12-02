import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { importReferenceMaterials, type RawMaterialInput } from '@/lib/career/materials';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const items = Array.isArray(body.items) ? (body.items as RawMaterialInput[]) : undefined;
    const filePath = typeof body.filePath === 'string' ? body.filePath : undefined;
    const result = await importReferenceMaterials(userId, { items, filePath });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
