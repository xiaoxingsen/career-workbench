import { NextRequest, NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';
import { checkFile } from '@/lib/career/file-check';

/**
 * Re-reads the files that were produced for this final and compares them with
 * the version that was frozen. A recruiter only sees the file, so the file is
 * what gets checked.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;
    const final = await service.getFinal(userId, id);
    if (!final) return NextResponse.json({ error: '定稿不存在' }, { status: 404 });

    const directory = service.exportsDir();
    const sections = (final.content.sections ?? []) as Parameters<typeof checkFile>[1];
    const wanted = (request.nextUrl.searchParams.get('format') ?? 'both').toLowerCase();
    const read = async (kind: 'docx' | 'pdf') => {
      try {
        return await readFile(join(directory, `${id}.${kind}`));
      } catch {
        return null;
      }
    };

    const docx = wanted === 'pdf' ? null : await read('docx');
    const pdf = wanted === 'docx' ? null : await read('pdf');
    const checks = [];
    if (wanted !== 'pdf') checks.push(docx ? await checkFile(docx, sections, 'docx') : { format: 'unreadable' as const, ok: false, findings: [{ field: 'DOCX', problem: '未能读取：文件不存在。' }], radicals: 0, replacementChars: 0 });
    if (wanted !== 'docx') checks.push(pdf ? await checkFile(pdf, sections, 'pdf') : { format: 'unreadable' as const, ok: false, findings: [{ field: 'PDF', problem: '未能读取：文件不存在。' }], radicals: 0, replacementChars: 0 });

    return NextResponse.json({ finalId: id, ok: checks.every((check) => check.ok), checks });
  } catch (error) {
    return failure(error);
  }
}
