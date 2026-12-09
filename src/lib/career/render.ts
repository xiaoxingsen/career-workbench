import { parseEntryMeta } from './structure';
import type { Fact, HeadingEdit, Overrides, Pick } from './types';

/**
 * Turns a draft's picks into the sections JadeAI already knows how to edit,
 * export and interview against. The draft is therefore an ordinary résumé to
 * the rest of the app, with one extra link back to the job it was made for.
 */

export interface ResumeSection {
  type: string;
  title: string;
  visible: boolean;
  content: Record<string, unknown>;
}

const SECTION_TITLES: Record<string, string> = {
  personal_info: '个人信息',
  summary: '个人简介',
  skills: '专业技能',
  work_experience: '工作经历',
  projects: '项目经历',
  education: '教育背景',
  实习经历: '实习经历',
  项目经历: '项目经历',
};

/** A heading or line that says the entry was an internship, not a job. */
const INTERNSHIP = /实习|Intern(?:ship)?\b/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * The header line for one field, read from THIS draft's picks only.
 *
 * It used to fall back to the first matching paragraph in the whole master. That
 * fallback is what put an old address back into the file: editing (or deleting)
 * the field in the draft left no pick behind, the fallback found the paragraph
 * the master still had, and the frozen file printed it. A draft that decided not
 * to print a field now prints nothing; the master paragraph stays in the source
 * panel, where it belongs.
 */
function fieldValue(picks: Pick[], factOf: Map<string, Fact>, label: string): string {
  const pick = picks.find((item) => {
    const fact = factOf.get(item.factId);
    return Boolean(fact && fact.section === '基本信息' && fact.group === label && fact.kind === 'field');
  });
  if (!pick) return '';
  return pick.text.replace(/^[^：:]+[：:]+\s*/, '').trim();
}

/** `2024.07` or `2024.7` → `2024-07`, the form the templates print. */
const isoMonth = (value: string) => {
  const match = /^(\d{4})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return '';
  return match[2] ? `${match[1]}-${match[2].padStart(2, '0')}` : match[1];
};

interface EntryParts {
  name: string;
  org: string;
  role: string;
  start: string;
  end: string;
  current: boolean;
  subtitle: string;
}

/** A period printed in front of a heading: `2024.03-2025.03基于三维仿真的…研究`. */
const LEADING_PERIOD = /^\s*\d{4}\s*[.年/-]\s*\d{1,2}(?:\s*月)?\s*[-–—~～至到]+\s*(?:\d{4}\s*[.年/-]\s*\d{1,2}(?:\s*月)?|至今)\s*/;

/** Splits an experience heading into what a résumé item needs. Falls back to the heading as printed. */
export function describeEntry(title: Fact | undefined, subtitles: Fact[]): EntryParts {
  // The period is printed once, on the right; a file that starts its heading
  // with it must not have it twice.
  const printed = title?.text ?? '';
  const heading = title?.entry?.start ? printed.replace(LEADING_PERIOD, '') : printed;
  const meta = title?.entry;
  const name = squash(heading.split(/[｜|　]/)[0] ?? heading);
  const org = meta?.org || name;
  const role = meta?.title || (meta ? '' : heading);
  return {
    name,
    org,
    role,
    start: isoMonth(meta?.start ?? ''),
    end: isoMonth(meta?.end ?? ''),
    current: meta?.current ?? false,
    subtitle: subtitles.map((fact) => fact.text).join('　'),
  };
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Applies the draft's edited wording to a header fact so `buildSections`
 * never falls back to stale master wording after a full-editor rename.
 */
function effectiveHeaderFact(
  pick: Pick | undefined,
  raw: Fact | undefined,
  headingEdit?: HeadingEdit,
): Fact | undefined {
  if (!raw) return undefined;
  if (!pick) return raw;
  const edited = pick.text.trim();
  const changed = edited && edited !== pick.original.trim();
  if (!changed && !headingEdit) return raw;
  const reparsed = changed ? parseEntryMeta(edited) : null;
  const baseEntry = raw.entry ?? { org: '', title: '', start: '', end: '', current: false };
  const entry = headingEdit
    ? {
        ...baseEntry,
        org: headingEdit.company ?? headingEdit.institution ?? baseEntry.org,
        title:
          headingEdit.position ??
          (headingEdit.degree || headingEdit.field
            ? [headingEdit.degree, headingEdit.field].filter(Boolean).join(' ')
            : baseEntry.title),
        start: headingEdit.startDate ?? baseEntry.start,
        end: headingEdit.endDate ?? baseEntry.end,
        current: headingEdit.current ?? baseEntry.current,
      }
    : reparsed ?? (changed ? { ...baseEntry, org: '', title: edited } : raw.entry);
  return {
    ...raw,
    text: changed ? edited : raw.text,
    ...(entry ? { entry } : {}),
  };
}

export function buildSections(facts: Fact[], picks: Pick[], jobTitle: string, overrides?: Overrides): ResumeSection[] {
  const picked = picks.filter((pick) => facts.some((fact) => fact.id === pick.factId));
  const factOf = new Map(facts.map((fact) => [fact.id, fact]));
  const headingEdits = overrides?.headingEdits ?? {};
  const sections: ResumeSection[] = [];

  const age = fieldValue(picked, factOf, '年龄');
  const gender = fieldValue(picked, factOf, '性别');
  const yearsOfExperience = fieldValue(picked, factOf, '工作年限');
  const hometown = fieldValue(picked, factOf, '籍贯');
  const educationLevel = fieldValue(picked, factOf, '学历');
  const wechat = fieldValue(picked, factOf, '微信');
  const website = fieldValue(picked, factOf, '个人网站');
  const politicalStatus = fieldValue(picked, factOf, '政治面貌');
  const ethnicity = fieldValue(picked, factOf, '民族');
  const maritalStatus = fieldValue(picked, factOf, '婚姻状况');
  sections.push({
    type: 'personal_info',
    title: SECTION_TITLES.personal_info,
    visible: true,
    content: {
      // The line under the name is the job applied for, never a past title.
      fullName: fieldValue(picked, factOf, '姓名'),
      jobTitle: jobTitle,
      email: fieldValue(picked, factOf, '邮箱'),
      phone: fieldValue(picked, factOf, '电话'),
      location: fieldValue(picked, factOf, '住址'),
      ...(age ? { age } : {}),
      ...(gender ? { gender } : {}),
      ...(yearsOfExperience ? { yearsOfExperience } : {}),
      ...(hometown ? { hometown } : {}),
      ...(educationLevel ? { educationLevel } : {}),
      ...(wechat ? { wechat } : {}),
      ...(website ? { website } : {}),
      ...(politicalStatus ? { politicalStatus } : {}),
      ...(ethnicity ? { ethnicity } : {}),
      ...(maritalStatus ? { maritalStatus } : {}),
    },
  });

  const summaryTexts = picked.filter((pick) => factOf.get(pick.factId)?.section === '个人简介').map((pick) => pick.text);
  if (summaryTexts.length > 0) {
    sections.push({ type: 'summary', title: SECTION_TITLES.summary, visible: true, content: { text: summaryTexts.join('\n') } });
  }

  const skillPicks = picked.filter((pick) => factOf.get(pick.factId)?.section === '专业技能');
  if (skillPicks.length > 0) {
    sections.push({
      type: 'skills',
      title: SECTION_TITLES.skills,
      visible: true,
      content: {
        categories: skillPicks.map((pick) => {
          const [name, ...rest] = pick.text.split(/[：:]/);
          const hasColon = rest.length > 0;
          const skillsSource = hasColon ? rest.join('：') : name;
          return {
            id: `skill-${pick.factId}`,
            name: hasColon ? squash(name) : '核心技能',
            skills: squash(skillsSource).split(/[、，,]/).map((skill) => skill.trim()).filter(Boolean),
          };
        }),
      },
    });
  }

  const itemSections: [string, string][] = [
    ['工作经历', 'work_experience'],
    ['实习经历', 'work_experience'],
    ['项目经历', 'projects'],
  ];
  // One 实习经历 section, whichever heading the entries came in under.
  // Two passes used to emit it twice: the 工作经历 pass for the internships it
  // moved over, and the 实习经历 pass for the ones already filed there.
  const internItems: Record<string, unknown>[] = [];
  let workIndex = -1;
  // Project order follows the picks: the user's manual order first, then the
  // order this job's own scoring produced, and only then the master's order.
  // applyOverrides already sorts that way, so reading the picks in sequence is
  // the whole rule; education and work keep the master's chronological order.
  const pickRank = new Map<string, number>();
  for (const [index, pick] of picks.entries()) {
    if (!pickRank.has(pick.factId)) pickRank.set(pick.factId, index);
  }
  const rankOf = (group: string): number => {
    let best: number | undefined;
    for (const fact of facts) {
      if (fact.group !== group) continue;
      const rank = pickRank.get(fact.id);
      if (rank === undefined) continue;
      if (best === undefined || rank < best) best = rank;
    }
    return best ?? Number.MAX_SAFE_INTEGER;
  };
  for (const [section, type] of itemSections) {
    const natural = [...new Set(facts.filter((fact) => fact.section === section).map((fact) => fact.group))];
    const groups =
      type === 'projects'
        ? natural
            .map((group, index) => ({ group, index, rank: rankOf(group) }))
            .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
            .map((item) => item.group)
        : natural;
    const items: Record<string, unknown>[] = [];
    for (const group of groups) {
      const members = facts.filter((fact) => fact.group === group);
      const titlePicks = picked.filter((pick) => factOf.get(pick.factId)?.group === group && factOf.get(pick.factId)?.kind === 'header');
      const titlePick = titlePicks.find((pick) => {
        const fact = factOf.get(pick.factId);
        return Boolean(fact?.entry?.org || fact?.entry?.start);
      }) ?? titlePicks[0];
      const rawTitle = titlePick ? factOf.get(titlePick.factId) : undefined;
      const hEdit = titlePick ? headingEdits[titlePick.factId] : undefined;
      const title = effectiveHeaderFact(titlePick, rawTitle, hEdit);
      if (!title && type !== 'projects') continue;
      const bullets = picked.filter((pick) => factOf.get(pick.factId)?.group === group && factOf.get(pick.factId)?.kind === 'bullet');
      if (type === 'projects' && bullets.length === 0 && !title) continue;
      if (type === 'projects' && bullets.length === 0) continue;
      // Only the subtitles printed with the chosen heading belong to it.
      const titleFile = rawTitle?.sources[0]?.file;
      const titleBlock = rawTitle ? normalizeKey(rawTitle.block) : '';
      const subtitles = rawTitle
        ? picked
            .map((pick) => effectiveHeaderFact(pick, factOf.get(pick.factId), headingEdits[pick.factId]))
            .filter((fact): fact is Fact => Boolean(fact && fact.kind === 'header' && fact.id !== title?.id && fact.sources[0]?.file === titleFile && normalizeKey(fact.block) === titleBlock))
        : [];
      const parts = describeEntry(title, subtitles);
      // The heading's fact id, not a positional string: two entries whose
      // name and group had the same length used to collide, and every
      // rebuild renumbered everything.
      const common = {
        id: title?.id ?? `item-${group}`,
        startDate: hEdit?.startDate ?? parts.start,
        endDate: hEdit?.endDate !== undefined ? hEdit.endDate : (parts.end || null),
        current: hEdit?.current ?? parts.current,
        description: parts.subtitle,
        technologies: [] as string[],
        highlights: bullets.map((pick) => pick.text),
      };
      if (type === 'work_experience') {
        const position = hEdit?.position ?? (parts.role || parts.name);
        // Some source files glue "role + company" into one heading with no
        // separator and no parseable org; printing the same line as both would
        // repeat it. The heading is kept once, as the position.
        const company = hEdit?.company !== undefined
          ? hEdit.company
          : (parts.org && parts.org !== position ? parts.org : '');
        // Files often list an internship under the "工作经历" heading. Printing
        // it as a full-time job overstates it, so it moves to 实习经历 and says
        // so on the line (the review asked for exactly this). Only 工作经历 is
        // split — anything already under 实习经历 is known to be one.
        //
        // Identity is read from the entry itself (its heading, its parsed role
        // or employer, or an explicit structured flag), never from the bullet
        // text: a full-time role whose duties say "带培训实习生" is still a
        // full-time role, and the review caught that misread.
        const identity = [title?.text ?? '', parts.role, parts.name, parts.org].join(' ');
        const intern = section === '工作经历' && (title?.entry?.internship === true || INTERNSHIP.test(identity));
        const entry = {
          ...common,
          company,
          position: intern && !INTERNSHIP.test(position) ? `${position}（实习）` : position,
          location: '',
        };
        // Entries already filed under 实习经历 belong there too.
        (intern || section === '实习经历' ? internItems : items).push(entry);
      } else {
        const projectName =
          hEdit?.name ??
          (titlePick && titlePick.text.trim() !== titlePick.original.trim()
            ? titlePick.text.trim()
            : parts.name);
        items.push({ ...common, name: projectName, url: '' });
      }
    }
    if (items.length > 0) {
      if (section === '工作经历') workIndex = sections.length;
      sections.push({ type, title: SECTION_TITLES[section] ?? SECTION_TITLES[type], visible: true, content: { items } });
    }
  }
  if (internItems.length > 0) {
    const internship = { type: 'work_experience', title: SECTION_TITLES['实习经历'], visible: true, content: { items: internItems } };
    sections.splice(workIndex >= 0 ? workIndex + 1 : sections.length, 0, internship);
  }

  const educationGroups = [...new Set(facts.filter((fact) => fact.section === '教育背景').map((fact) => fact.group))];
  const education = educationGroups.flatMap((group) => {
    const titlePicks = picked.filter((pick) => factOf.get(pick.factId)?.group === group && factOf.get(pick.factId)?.kind === 'header');
    const titlePick = titlePicks.find((pick) => factOf.get(pick.factId)?.entry?.org) ?? titlePicks[0];
    const hEdit = titlePick ? headingEdits[titlePick.factId] : undefined;
    const title = effectiveHeaderFact(titlePick, titlePick ? factOf.get(titlePick.factId) : undefined, hEdit);
    if (!title) return [];
    const parts = describeEntry(title, []);
    const degree = hEdit?.degree ?? (['博士', '硕士', '本科'].find((level) => parts.role.includes(level)) ?? '');
    const field = hEdit?.field ?? squash(parts.role.replace(degree, ''));
    const highlights = picked.filter((pick) => factOf.get(pick.factId)?.group === group && factOf.get(pick.factId)?.kind === 'bullet').map((pick) => pick.text);
    return [{
      id: title?.id ?? `edu-${parts.org}`,
      institution: hEdit?.institution ?? parts.org,
      degree: degree || parts.role,
      field,
      startDate: hEdit?.startDate ?? parts.start,
      endDate: hEdit?.endDate ?? parts.end,
      highlights,
    }];
  });
  if (education.length > 0) sections.push({ type: 'education', title: SECTION_TITLES.education, visible: true, content: { items: education } });

  // Everything else (科研经历, 荣誉奖项…) is a titled list of entries.
  const handled = new Set(['基本信息', '个人简介', '专业技能', '工作经历', '实习经历', '项目经历', '教育背景', '求职意向', '补充说明']);
  for (const section of [...new Set(facts.map((fact) => fact.section))]) {
    if (handled.has(section)) continue;
    const groups = [...new Set(facts.filter((fact) => fact.section === section).map((fact) => fact.group))];
    const items: Record<string, unknown>[] = groups.flatMap((group, index) => {
      const bullets = picked.filter((pick) => factOf.get(pick.factId)?.group === group && factOf.get(pick.factId)?.kind === 'bullet');
      if (bullets.length === 0) return [];
      const titlePick = picked.find((pick) => {
        const fact = factOf.get(pick.factId);
        return fact?.group === group && fact.kind === 'header';
      });
      const title = titlePick ? factOf.get(titlePick.factId) : undefined;
      const hEdit = titlePick ? headingEdits[titlePick.factId] : undefined;
      const customTitle = hEdit?.title ?? (titlePick && titlePick.text.trim() !== titlePick.original.trim() ? titlePick.text.trim() : title?.text) ?? group;
      return [{ id: title?.id ?? `custom-${index}`, title: customTitle, description: bullets.map((pick) => pick.text).join('\n') }];
    });
    if (items.length > 0) sections.push({ type: 'custom', title: section, visible: true, content: { items } });
  }
  return sections;
}

const normalizeKey = (value: string) => value.replace(/\s+/g, '');

/** The résumé as plain lines, in reading order — what the preview and the page estimate are built from. */
export function plainText(sections: ResumeSection[]): string {
  const lines: string[] = [];
  for (const section of sections) {
    const content = section.content;
    if (section.type === 'personal_info' && isRecord(content)) {
      lines.push(String(content.fullName ?? ''), String(content.jobTitle ?? ''), [content.phone, content.email, content.location].filter(Boolean).join(' · '));
      continue;
    }
    if (typeof content.text === 'string' && content.text) lines.push(section.title, content.text);
    if (Array.isArray(content.categories)) {
      lines.push(section.title, ...content.categories.map((category) => (isRecord(category) ? `${category.name}：${(category.skills as string[]).join('、')}` : '')));
    }
    if (Array.isArray(content.items)) {
      lines.push(section.title);
      for (const item of content.items) {
        if (!isRecord(item)) continue;
        const period = item.startDate ? `${item.startDate} – ${(item.endDate as string) || '至今'}` : '';
        lines.push([item.company ?? item.institution ?? item.name ?? item.title, item.position ?? item.degree ?? item.field ?? '', period].filter(Boolean).join(' | '));
        if (typeof item.description === 'string' && item.description) lines.push(item.description);
        if (Array.isArray(item.highlights)) lines.push(...item.highlights.map(String));
      }
    }
  }
  return lines.filter(Boolean).join('\n');
}
