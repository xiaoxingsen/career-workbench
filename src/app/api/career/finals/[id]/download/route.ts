import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

/** A past application's file. Serves the stored file, or renders it again from the frozen content if the file is gone. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const rawFormat = request.nextUrl.searchParams.get('format');
    const format: 'docx' | 'pdf' | 'png' | 'jpg' =
      rawFormat === 'docx' || rawFormat === 'png' || rawFormat === 'jpg' ? rawFormat : 'pdf';
    const rawSections = request.nextUrl.searchParams.get('sections') ?? '';
    const sectionIds = rawSections ? rawSections.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const file = await service.getFinalFile(userId, id, format, sectionIds);
    const contentType =
      format === 'docx'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : format === 'png'
          ? 'image/png'
          : format === 'jpg'
            ? 'image/jpeg'
            : 'application/pdf';
    return new NextResponse(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${encodeURIComponent(file.fileName)}"`,
      },
    });
  } catch (error) {
    return failure(error);
  }
}
