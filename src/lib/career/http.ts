import { NextRequest, NextResponse } from 'next/server';
import { resolveUser, getUserIdFromRequest } from '@/lib/auth/helpers';
import type { ImportInput } from './service';
import { TransferError } from './transfer';
import type { Fact } from './types';

/** The one local user in desktop mode, resolved the same way every other route does. */
export async function requireUser(request: NextRequest): Promise<string | null> {
  const user = await resolveUser(getUserIdFromRequest(request));
  return user?.id ?? null;
}

export const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** Errors carry their own status when they are about the request; everything else is a 400 with the reason. */
export function failure(error: unknown) {
  if (error instanceof Error && 'status' in error && typeof (error as { status?: unknown }).status === 'number') {
    const typed = error as Error & {
      status: number;
      serverRevision?: number;
      code?: string;
      unconfirmedItems?: unknown[];
      unfilledPlaceholders?: unknown[];
    };
    return NextResponse.json(
      {
        error: typed.message,
        ...(typed.serverRevision !== undefined ? { serverRevision: typed.serverRevision } : {}),
        ...(typed.code !== undefined ? { code: typed.code } : {}),
        ...(typed.unconfirmedItems !== undefined ? { unconfirmedItems: typed.unconfirmedItems } : {}),
        ...(typed.unfilledPlaceholders !== undefined ? { unfilledPlaceholders: typed.unfilledPlaceholders } : {}),
      },
      { status: typed.status },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message || '操作失败' }, { status: 400 });
}

/**
 * Answers for the master exchange: a refused file needs its list of problems and
 * a non-empty target needs the counts the user is about to replace, neither of
 * which `failure` carries.
 */
export function transferFailure(error: unknown) {
  if (error instanceof TransferError) {
    return NextResponse.json({ error: error.message, code: error.code, problems: error.problems, existing: error.existing }, { status: error.status });
  }
  return failure(error);
}

/** The client sends either a file with its last-modified time, or text, or a JadeAI résumé JSON. */
/** `context=project` plus the authorised section names; anything else reads as a résumé. */
function contextOf(raw: unknown, sections: unknown): Pick<ImportInput, 'context' | 'contextSections'> {
  if (raw !== 'project') return {};
  const list = Array.isArray(sections)
    ? sections.map((item) => String(item)).filter(Boolean)
    : typeof sections === 'string' && sections.trim()
      ? sections.split(/[,，|]/).map((item) => item.trim()).filter(Boolean)
      : undefined;
  return list && list.length > 0 ? { context: 'project', contextSections: list } : { context: 'project' };
}

export async function readImport(request: NextRequest): Promise<ImportInput> {
  const flag = (value: unknown) => value === true || value === 'true' || value === '1' || value === 'on';
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new Error('没有收到文件');
    return {
      name: file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
      modifiedAt: String(form.get('modifiedAt') ?? '') || undefined,
      adopt: flag(form.get('adopt')),
      provisionalLatest: flag(form.get('provisionalLatest')),
      ...contextOf(form.get('context'), form.get('contextSections')),
    };
  }
  const body = await request.json();
  const common = {
    adopt: body.adopt === true,
    provisionalLatest: body.provisionalLatest === true,
    ...contextOf(body.context, body.contextSections),
  };
  if (Array.isArray(body.facts)) {
    return {
      name: String(body.name ?? '预览导入'),
      facts: body.facts as Fact[],
      ...(typeof body.modifiedAt === 'string' && body.modifiedAt ? { modifiedAt: body.modifiedAt } : {}),
      ...common,
    };
  }
  if (typeof body.text === 'string') return { name: String(body.name ?? '手工粘贴'), text: body.text, ...common };
  if (body.json) return { name: String(body.name ?? '结构化简历'), json: body.json, ...common };
  throw new Error('没有收到可导入的内容');
}
