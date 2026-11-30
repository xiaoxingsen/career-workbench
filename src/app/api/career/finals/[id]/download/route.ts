import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** A past application's file. Serves the stored file, or renders it again from the frozen content if the file is gone. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const format = request.nextUrl.searchParams.get('format') === 'docx' ? 'docx' : 'pdf';
    const rawSections = request.nextUrl.searchParams.get('sections') ?? '';
    const sectionIds = rawSections ? rawSections.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const file = await service.getFinalFile(userId, id, format, sectionIds);
    return new NextResponse(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': format === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/pdf',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(file.fileName)}"`,
      },
    });
  } catch (error) {
    return failure(error);
  }
}
