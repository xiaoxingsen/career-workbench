import { NextRequest, NextResponse } from 'next/server';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { resolveUser, getUserIdFromRequest } from '@/lib/auth/helpers';
import { DEFAULT_SECTIONS } from '@/lib/constants';
import { getMasterResumePreview } from '@/lib/career/service';

export async function GET(request: NextRequest) {
  try {
    const fingerprint = getUserIdFromRequest(request);
    const user = await resolveUser(fingerprint);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const resumes = await resumeRepository.findAllByUserId(user.id);
    return NextResponse.json(resumes);
  } catch (error) {
    console.error('GET /api/resume error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const fingerprint = getUserIdFromRequest(request);
    const user = await resolveUser(fingerprint);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { title, template, language, sections, themeConfig, fromMaster } = body;

    let resolvedTitle = typeof title === 'string' && title.trim() ? title.trim() : '';
    let resolvedTheme = themeConfig;
    let resolvedSections = Array.isArray(sections) && sections.length > 0 ? sections : null;

    if (!resolvedSections && fromMaster === true) {
      const masterPreview = await getMasterResumePreview(user.id, typeof template === 'string' ? template : undefined);
      if (masterPreview.hasMaster && masterPreview.sections.length > 0) {
        resolvedSections = masterPreview.sections;
        if (!resolvedTitle) resolvedTitle = masterPreview.title;
        if (!resolvedTheme) resolvedTheme = masterPreview.themeConfig;
      }
    }

    const resume = await resumeRepository.create({
      userId: user.id,
      title: resolvedTitle || '未命名简历',
      template: template || 'classic',
      language: language || 'zh',
      ...(resolvedTheme ? { themeConfig: resolvedTheme } : {}),
    });

    if (resume) {
      if (resolvedSections && resolvedSections.length > 0) {
        // Import / from-master mode: use provided sections, ignore original ids
        for (let i = 0; i < resolvedSections.length; i++) {
          const s = resolvedSections[i];
          await resumeRepository.createSection({
            resumeId: resume.id,
            type: s.type,
            title: s.title,
            sortOrder: i,
            visible: s.visible,
            content: s.content,
          });
        }
      } else {
        // Default mode: create empty sections
        const lang = resume.language || 'zh';
        for (let i = 0; i < DEFAULT_SECTIONS.length; i++) {
          const s = DEFAULT_SECTIONS[i];
          const sectionTitle = lang === 'en' ? s.titleEn : s.titleZh;
          let content: unknown = {};

          if (s.type === 'personal_info') {
            content = { fullName: '', jobTitle: '', email: '', phone: '', location: '' };
          } else if (s.type === 'summary') {
            content = { text: '' };
          } else if (s.type === 'work_experience' || s.type === 'education' || s.type === 'projects' || s.type === 'certifications' || s.type === 'languages' || s.type === 'github' || s.type === 'custom') {
            content = { items: [] };
          } else if (s.type === 'skills') {
            content = { categories: [] };
          }

          await resumeRepository.createSection({
            resumeId: resume.id,
            type: s.type,
            title: sectionTitle,
            sortOrder: i,
            content,
          });
        }
      }

      const fullResume = await resumeRepository.findById(resume.id);
      return NextResponse.json(fullResume, { status: 201 });
    }

    return NextResponse.json({ error: 'Failed to create resume' }, { status: 500 });
  } catch (error) {
    console.error('POST /api/resume error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
