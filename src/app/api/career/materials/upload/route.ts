import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import {
  uploadDocumentMaterials,
  type DocumentMaterialUploadInput,
} from '@/lib/career/materials';
import type { MaterialPositioning } from '@/lib/career/materials-types';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const VALID_POS = new Set<MaterialPositioning>([
  'verified_work',
  'domain_study',
  'portfolio_case',
  'unassigned',
]);

function parsePositioning(raw: unknown): MaterialPositioning {
  return typeof raw === 'string' && VALID_POS.has(raw as MaterialPositioning)
    ? (raw as MaterialPositioning)
    : 'verified_work';
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const contentType = request.headers.get('content-type') ?? '';
    const inputs: DocumentMaterialUploadInput[] = [];

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const positioning = parsePositioning(form.get('positioning'));
      const sourceGroup = typeof form.get('sourceGroup') === 'string' ? String(form.get('sourceGroup')).trim() : '';
      const org = typeof form.get('org') === 'string' ? String(form.get('org')).trim() : '';
      const customTitle = typeof form.get('title') === 'string' ? String(form.get('title')).trim() : '';
      const pastedText = typeof form.get('text') === 'string' ? String(form.get('text')).trim() : '';

      const files = [...form.getAll('files'), ...form.getAll('file')].filter(
        (entry): entry is File => entry instanceof File && entry.size > 0,
      );

      for (const file of files) {
        if (file.size > MAX_FILE_BYTES) {
          throw Object.assign(new Error(`文件「${file.name}」超过 20MB 上限，请拆分后再上传`), {
            status: 400,
          });
        }
        inputs.push({
          filename: file.name,
          title: files.length === 1 && customTitle ? customTitle : undefined,
          bytes: Buffer.from(await file.arrayBuffer()),
          positioning,
          sourceGroup: sourceGroup || undefined,
          org: org || undefined,
        });
      }

      if (pastedText) {
        inputs.push({
          title: customTitle || undefined,
          text: pastedText,
          positioning,
          sourceGroup: sourceGroup || '手工粘贴素材',
          org: org || undefined,
        });
      }
    } else {
      const body = (await request.json().catch(() => ({}))) as {
        title?: unknown;
        text?: unknown;
        positioning?: unknown;
        sourceGroup?: unknown;
        org?: unknown;
        items?: Array<{
          title?: unknown;
          text?: unknown;
          positioning?: unknown;
          sourceGroup?: unknown;
          org?: unknown;
        }>;
      };

      if (Array.isArray(body.items)) {
        for (const item of body.items) {
          if (typeof item?.text !== 'string' || !item.text.trim()) continue;
          inputs.push({
            title: typeof item.title === 'string' ? item.title : undefined,
            text: item.text,
            positioning: parsePositioning(item.positioning),
            sourceGroup: typeof item.sourceGroup === 'string' ? item.sourceGroup : undefined,
            org: typeof item.org === 'string' ? item.org : undefined,
          });
        }
      } else if (typeof body.text === 'string' && body.text.trim()) {
        inputs.push({
          title: typeof body.title === 'string' ? body.title : undefined,
          text: body.text,
          positioning: parsePositioning(body.positioning),
          sourceGroup: typeof body.sourceGroup === 'string' ? body.sourceGroup : '手工粘贴素材',
          org: typeof body.org === 'string' ? body.org : undefined,
        });
      }
    }

    const result = await uploadDocumentMaterials(userId, inputs);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
