import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { promoteDraftSectionToMaster } from '@/lib/career/service';

const ALLOWED_SECTIONS = new Set(['项目经历', '工作经历', '专业技能', '个人简介']);

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const { id } = await params;

    const body = (await request.json().catch(() => ({}))) as {
      section?: unknown;
      header?: unknown;
      targetGroup?: unknown;
      bullets?: unknown;
    };

    const sectionRaw = typeof body.section === 'string' ? body.section.trim() : '项目经历';
    if (!ALLOWED_SECTIONS.has(sectionRaw)) {
      return NextResponse.json({ error: '不支持收入底稿的板块类型' }, { status: 400 });
    }

    const bullets = Array.isArray(body.bullets)
      ? body.bullets.filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
      : [];

    const result = await promoteDraftSectionToMaster(userId, id, {
      section: sectionRaw as '项目经历' | '工作经历' | '专业技能' | '个人简介',
      header: typeof body.header === 'string' ? body.header : undefined,
      targetGroup: typeof body.targetGroup === 'string' ? body.targetGroup : undefined,
      bullets,
    });

    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
