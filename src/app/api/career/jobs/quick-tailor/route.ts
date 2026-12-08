import { NextRequest, NextResponse } from 'next/server';
import { failure, requireUser, unauthorized } from '@/lib/career/http';
import { createJob, generateDraft } from '@/lib/career/service';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const body = (await request.json().catch(() => ({}))) as {
      company?: unknown;
      title?: unknown;
      jd?: unknown;
      link?: unknown;
    };

    const company = typeof body.company === 'string' && body.company.trim() ? body.company.trim() : '目标公司';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const jd = typeof body.jd === 'string' ? body.jd.trim() : '';
    const link = typeof body.link === 'string' ? body.link.trim() : '';

    if (!title) {
      return NextResponse.json({ error: '请填写目标岗位名称' }, { status: 400 });
    }
    if (!jd) {
      return NextResponse.json({ error: '请粘贴目标岗位 JD 内容' }, { status: 400 });
    }

    const job = await createJob(userId, { company, title, jd, link });
    const { draft } = await generateDraft(userId, job.id, {
      pages: 0,
      allowModel: false,
      allowProvisional: true,
    });

    return NextResponse.json({ job, draftId: draft.id });
  } catch (error) {
    return failure(error);
  }
}
