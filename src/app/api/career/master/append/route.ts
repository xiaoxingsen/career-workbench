import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';

function parseKind(raw: unknown): 'bullet' | 'header' | 'field' | undefined {
  if (raw === 'header' || raw === 'field' || raw === 'bullet') return raw;
  return undefined;
}

/** Adds one or a batch of structured paragraphs/fields to the master résumé, as a new revision. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = (await request.json().catch(() => ({}))) as {
      baseRevision?: unknown;
      items?: Array<{ section?: unknown; group?: unknown; text?: unknown; kind?: unknown; provisional?: unknown; note?: unknown }>;
      section?: unknown;
      group?: unknown;
      text?: unknown;
      kind?: unknown;
      provisional?: unknown;
      note?: unknown;
    };

    if (Array.isArray(body.items)) {
      const items = body.items.map((item) => ({
        section: String(item?.section ?? ''),
        group: typeof item?.group === 'string' ? item.group : undefined,
        text: String(item?.text ?? ''),
        kind: parseKind(item?.kind),
        provisional: item?.provisional === true,
        note: typeof item?.note === 'string' ? item.note : undefined,
      }));
      return NextResponse.json(
        await service.appendParagraphs(userId, {
          baseRevision: Number(body.baseRevision),
          items,
        }),
        { status: 201 },
      );
    }

    return NextResponse.json(
      await service.appendParagraph(userId, {
        baseRevision: Number(body.baseRevision),
        section: String(body.section ?? ''),
        group: String(body.group ?? ''),
        text: String(body.text ?? ''),
        kind: parseKind(body.kind) ?? 'bullet',
        provisional: body.provisional === true,
        note: typeof body.note === 'string' ? body.note : undefined,
      }),
      { status: 201 },
    );
  } catch (error) {
    return failure(error);
  }
}
