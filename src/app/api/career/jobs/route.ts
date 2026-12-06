import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { careerDiscoveredJobs } from '@/lib/db/schema-career';
import { requireUser, unauthorized, failure } from '@/lib/career/http';
import * as service from '@/lib/career/service';
import { importDiscoveredJobs } from '@/lib/career/discovery';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    return NextResponse.json(await service.listJobs(userId));
  } catch (error) {
    return failure(error);
  }
}

/** Company, title, JD and an optional link. The JD is cut into its sentences right away; nothing here needs the network. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    if (!userId) return unauthorized();
    const body = await request.json();
    const created = await service.createJob(userId, {
      company: String(body.company ?? ''),
      title: String(body.title ?? ''),
      jd: String(body.jd ?? ''),
      link: typeof body.link === 'string' ? body.link : '',
    });

    let syncedDiscoveredId: string | null = null;
    if (body.syncToDiscovery === true) {
      try {
        const imported = await importDiscoveredJobs(userId, {
          format: 'single',
          platform: typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim() : 'boss',
          job: {
            company: created.company,
            title: created.title,
            salary: typeof body.salary === 'string' ? body.salary : '',
            city: typeof body.city === 'string' ? body.city : '',
            url: created.link,
            jd: created.jd,
            status: 'imported',
          },
        });
        const first = imported.items[0];
        if (first) {
          syncedDiscoveredId = first.id;
          await db
            .update(careerDiscoveredJobs)
            .set({ linkedJobId: created.id, status: 'imported', updatedAt: new Date() })
            .where(eq(careerDiscoveredJobs.id, first.id));
        }
      } catch {
        // Non-fatal: manual job creation still succeeds
      }
    }

    return NextResponse.json({ ...created, syncedDiscoveredId }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
