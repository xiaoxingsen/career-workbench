import { NextRequest, NextResponse } from 'next/server';
import { importDiscoveredJobs, type ImportDiscoveredInput } from '@/lib/career/discovery';
import { failure, requireUser, unauthorized } from '@/lib/career/http';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();

    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ error: '没有收到上传文件' }, { status: 400 });
      }
      const platform = String(form.get('platform') ?? 'boss');
      const rawFormat = String(form.get('format') ?? '').trim().toLowerCase();
      const fileName = file.name.toLowerCase();
      const buffer = Buffer.from(await file.arrayBuffer());

      let format: ImportDiscoveredInput['format'];
      if (rawFormat === 'getjobs_db' || fileName.endsWith('.db') || fileName.endsWith('.sqlite')) {
        format = 'getjobs_db';
      } else if (rawFormat === 'json' || fileName.endsWith('.json')) {
        format = 'json';
      } else if (rawFormat === 'csv' || fileName.endsWith('.csv') || fileName.endsWith('.tsv')) {
        format = 'csv';
      } else {
        format = 'text';
      }

      const payload: ImportDiscoveredInput =
        format === 'getjobs_db'
          ? { format, platform, buffer }
          : format === 'json'
            ? { format, platform, json: JSON.parse(buffer.toString('utf8')) }
            : { format, platform, text: buffer.toString('utf8') };

      return NextResponse.json(await importDiscoveredJobs(userId, payload), { status: 201 });
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const format = (typeof body.format === 'string' ? body.format : 'text') as ImportDiscoveredInput['format'];
    const platform = typeof body.platform === 'string' ? body.platform : 'boss';

    if (format === 'single') {
      const job = (body.job && typeof body.job === 'object' ? body.job : body) as Record<string, unknown>;
      return NextResponse.json(
        await importDiscoveredJobs(userId, {
          format: 'single',
          platform,
          job: {
            platform: typeof job.platform === 'string' ? job.platform : platform,
            company: String(job.company ?? ''),
            title: String(job.title ?? ''),
            salary: typeof job.salary === 'string' ? job.salary : '',
            city: typeof job.city === 'string' ? job.city : '',
            experience: typeof job.experience === 'string' ? job.experience : '',
            education: typeof job.education === 'string' ? job.education : '',
            hrName: typeof job.hrName === 'string' ? job.hrName : '',
            hrActive: typeof job.hrActive === 'string' ? job.hrActive : '',
            headhunter: Boolean(job.headhunter),
            url: typeof job.url === 'string' ? job.url : '',
            jd: typeof job.jd === 'string' ? job.jd : '',
          },
        }),
        { status: 201 },
      );
    }

    return NextResponse.json(
      await importDiscoveredJobs(userId, {
        format,
        platform,
        text: typeof body.text === 'string' ? body.text : undefined,
        json: body.json ?? body.items ?? body.jobs,
      }),
      { status: 201 },
    );
  } catch (error) {
    return failure(error);
  }
}
