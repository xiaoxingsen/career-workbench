import { NextRequest, NextResponse } from 'next/server';
import { exportMasterResume } from '@/lib/career/service';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      format?: unknown;
      sections?: unknown;
      factIds?: unknown;
      template?: unknown;
    };
    const format = body.format === 'docx' || body.format === 'md' ? body.format : 'pdf';
    const sections = Array.isArray(body.sections) ? body.sections.map(String).filter(Boolean) : undefined;
    const factIds = Array.isArray(body.factIds) ? body.factIds.map(String).filter(Boolean) : undefined;
    const template = typeof body.template === 'string' && body.template.trim() ? body.template.trim() : undefined;

    const { bytes, fileName, contentType } = await exportMasterResume(userId, {
      format,
      sections,
      factIds,
      template,
    });
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': contentType,
        'content-disposition': `attachment; filename="master-resume.${format}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'x-export-file-name': encodeURIComponent(fileName),
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return failure(error);
  }
}
