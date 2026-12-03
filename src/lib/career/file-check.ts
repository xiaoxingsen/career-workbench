import type { ResumeSection } from '@/types/resume';

export interface FileFinding {
  /** Which field or paragraph is wrong, in the wording the editor uses. */
  field: string;
  problem: string;
  expected?: string;
  found?: string;
  /** Where to go and fix it. */
  sectionId?: string;
  itemIndex?: number;
}

export interface FileCheck {
  format: 'docx' | 'pdf' | 'unreadable';
  ok: boolean;
  findings: FileFinding[];
  /** Characters a text search cannot find because the font encoded them oddly. */
  radicals: number;
  replacementChars: number;
}

const RADICAL = /[\u2e80-\u2fdf]/g;

interface Expectation {
  /** Must appear somewhere in the file. */
  tokens: string[];
  /** Must appear in this relative order. */
  ordered: string[];
  /** Tokens that name a person, a company or a school, so a miss says which. */
  labelled: { token: string; label: string }[];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function expectations(section: ResumeSection): Expectation {
  const content = section.content as unknown as Record<string, unknown>;
  const tokens: string[] = [];
  const ordered: string[] = [];
  const labelled: { token: string; label: string }[] = [];

  const field = (key: string) => text(content[key]);
  for (const key of ['fullName', 'jobTitle', 'email', 'phone', 'location', 'jobIntention']) {
    const value = field(key);
    if (value) tokens.push(value);
  }

  const summary = field('text');
  if (summary) {
    tokens.push(summary);
    ordered.push(summary);
  }

  const categories = Array.isArray(content.categories) ? (content.categories as Record<string, unknown>[]) : [];
  for (const category of categories) {
    const name = text(category.name);
    if (name) tokens.push(name);
    const items = Array.isArray(category.items) ? category.items : [];
    for (const item of items) {
      const value = text(item);
      if (value) tokens.push(value);
    }
  }

  const items = Array.isArray(content.items) ? (content.items as Record<string, unknown>[]) : [];
  const ITEM_LABELS: Record<string, string> = {
    name: '项目名或岗位名',
    position: '职位',
    company: '公司名',
    school: '学校名',
    degree: '学位',
    major: '专业',
    org: '单位名',
  };
  items.forEach((item, index) => {
    // The heading is printed as one line, but with separators that differ per
    // template; each part has to be findable on its own. A miss names the part,
    // and the entry's own title, so the reader knows which line to fix.
    for (const key of Object.keys(ITEM_LABELS)) {
      const value = text(item[key]);
      if (!value) continue;
      tokens.push(value);
      const entry = text(item.name) || text(item.org) || text(item.school) || `第 ${index + 1} 条`;
      labelled.push({ token: value, label: `${entry} 的${ITEM_LABELS[key]}` });
    }
    const highlights = Array.isArray(item.highlights) ? item.highlights : [];
    highlights.forEach((line, lineIndex) => {
      const value = text(line);
      if (!value) return;
      tokens.push(value);
      ordered.push(value);
      void index;
      void lineIndex;
    });
  });

  const certifications = Array.isArray(content.certifications) ? content.certifications : [];
  for (const entry of certifications) tokens.push(text(entry));

  // Everything else a template prints — a project's technologies line, a skill
  // category's items, an entry's description — lives somewhere in the section.
  // Collecting the strings generically keeps the extra-paragraph check honest
  // without repeating each template's field list here.
  const IGNORED = new Set(['id', 'type', 'visible', 'title', 'createdAt', 'updatedAt', 'sortOrder']);
  const collect = (value: unknown, depth = 0) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length >= 2) tokens.push(trimmed);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) collect(entry, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (IGNORED.has(key) || key.startsWith('_')) continue;
        collect(entry, depth + 1);
      }
    }
  };
  collect(content);

  return { tokens: [...new Set(tokens.filter(Boolean))], ordered, labelled };
}

function squash(value: string): string {
  return value.replace(/[\s\u00a0]+/g, '');
}

/** Find a token even when the extractor splits it across two paragraphs. */
function find(text: string, squashed: string, token: string): number {
  const direct = text.indexOf(token);
  if (direct >= 0) return direct;
  const wanted = squash(token);
  if (!wanted) return -1;
  return squashed.indexOf(wanted);
}

/** Is the token in the file, allowing a block to be checked line by line? */
function contains(squashed: string, token: string): boolean {
  const wanted = squash(token);
  if (!wanted) return true;
  if (squashed.includes(wanted)) return true;
  // A project-document block prints as several bullets, and a PDF may reorder
  // them, so a block counts as present when most of its own lines are there.
  const lines = token.split(/\r?\n/).map((line) => squash(line)).filter((line) => line.length >= 8);
  if (lines.length < 2) return false;
  const found = lines.filter((line) => squashed.includes(line)).length;
  return found / lines.length >= 0.8;
}

/**
 * Compares a produced file against the version that was frozen.
 *
 * It reports what a recruiter would notice: a contact detail that is not the
 * one on screen, a paragraph that went missing, two paragraphs that swapped
 * places, a sentence that appears twice, and text the PDF layer cannot search.
 */
/**
 * A paragraph is explained when its wording already lives in the frozen sections.
 *
 * Comparing paragraph to token one by one kept mis-reading joined lines (the
 * contact block prints three fields on one line, a skill category prints its
 * name and items together) and truncated highlights. Coverage of two-character
 * chunks against the whole frozen JSON answers the question that matters: is
 * there wording here that the frozen version never had?
 */
function explainedBy(line: string, universe: Set<string>): boolean {
  const flat = squash(line);
  const chunks: string[] = [];
  for (let i = 0; i + 2 <= flat.length; i += 1) chunks.push(flat.slice(i, i + 2));
  if (chunks.length === 0) return true;
  const known = chunks.filter((chunk) => universe.has(chunk)).length;
  return known / chunks.length >= 0.6;
}

/**
 * Paragraphs a Word file prints that no frozen line explains.
 *
 * A DOCX keeps its paragraphs separate, so an extra sentence is measurable;
 * a PDF wraps lines and would report most sentences as extras.
 */
function extraParagraphs(source: string, universe: Set<string>): string[] {
  const extras: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length < 8) continue;
    if ((line.match(/[\u4e00-\u9fff]/g) ?? []).length < 12) continue;
    if (!explainedBy(line, universe)) extras.push(line);
  }
  return extras;
}

export function inspectText(
  source: string,
  sections: ResumeSection[],
  format: FileCheck['format'],
  extraRadicals = 0,
): FileCheck {
  const findings: FileFinding[] = [];
  const radicals = (source.match(RADICAL) ?? []).length + extraRadicals;
  const replacementChars = (source.match(/\ufffd/g) ?? []).length;
  if (format === 'unreadable') {
    return { format, ok: false, findings: [{ field: '整份文件', problem: '未能读取：文件损坏或不是有效的 PDF/DOCX。' }], radicals, replacementChars };
  }
  if (radicals > 0 || replacementChars > 0) {
    findings.push({
      field: '文字编码层',
      problem: `检测到 ${radicals} 个部首异常字形、${replacementChars} 个替换乱码字符（可能影响检索与复制）`,
    });
  }

  const squashed = squash(source);
  const personal = sections.find((section) => section.type === 'personal_info');
  if (personal) {
    const content = personal.content as unknown as Record<string, unknown>;
    // Contact details are compared by name, so the finding says 邮箱 rather than
    // "个人信息里有一段找不到".
    for (const [label, key] of [['姓名', 'fullName'], ['邮箱', 'email'], ['电话', 'phone'], ['住址', 'location'], ['求职意向', 'jobIntention']] as const) {
      const wanted = text(content[key]);
      if (wanted && find(source, squashed, wanted) < 0) {
        findings.push({ field: label, problem: `文件里的${label}和编辑页不一致`, expected: wanted, sectionId: personal.id });
      }
    }
  }
  let lastHeadingAt = -1;
  for (const section of sections) {
    if (section.visible === false) continue;
    const heading = section.title ?? '';
    const headingAt = heading ? find(source, squashed, heading) : -1;
    if (heading && section.type !== 'personal_info' && section.type !== 'qrcodes' && headingAt < 0) {
      findings.push({ field: heading, problem: '文件里找不到这个小节标题（可能只印成了图片）', expected: heading, sectionId: section.id });
    }
    // Two chapters that swapped places still have all their lines, so only the
    // order of the headings themselves gives it away.
    if (headingAt >= 0 && section.type !== 'personal_info') {
      if (lastHeadingAt >= 0 && headingAt < lastHeadingAt) {
        findings.push({ field: heading, problem: '这一节印在了上一节的前面', expected: '小节顺序和定稿一致', sectionId: section.id });
      }
      lastHeadingAt = headingAt;
    }

    if (section.type === 'personal_info') continue;
    const { tokens, ordered, labelled } = expectations(section);
    const labelOf = new Map(labelled.map((entry) => [entry.token, entry.label]));
    for (const token of tokens) {
      if (!contains(squashed, token)) {
        const label = labelOf.get(token);
        findings.push({
          field: label ?? (heading || section.type),
          problem: label ? `文件里的${label}和定稿不一致` : '文件里找不到这段正文',
          expected: token,
          sectionId: section.id,
        });
      } else if (ordered.includes(token) && token.length >= 6 && squashed.split(squash(token)).length - 1 > 1) {
        findings.push({
          field: heading || section.type,
          problem: '这段正文重复出现',
          expected: token,
          found: `${squashed.split(squash(token)).length - 1} 次`,
          sectionId: section.id,
        });
      }
    }

    // Positions must come from one coordinate space: `find` may answer with an
    // offset inside the whitespace-free copy, and a PDF wraps a sentence across
    // two lines, so mixing the two reported every wrapped bullet as out of order.
    let cursor = -1;
    for (const [index, token] of ordered.entries()) {
      const wanted = squash(token);
      const at = wanted ? squashed.indexOf(wanted) : source.indexOf(token);
      if (at < 0) continue;
      if (at < cursor) {
        // A bullet that shares its first words with the bullet above ("负责…"
        // then "负责…") is not a reordering; only a real step back is.
        const previous = ordered[index - 1] ? squash(ordered[index - 1]) : '';
        if (!previous || !wanted.startsWith(previous.slice(0, 4))) {
          findings.push({ field: heading || section.type, problem: '这段正文的顺序和定稿不一致', expected: token, sectionId: section.id, itemIndex: index });
        }
      }
      cursor = Math.max(cursor, at);
    }
  }

  if (format === 'docx') {
    const universe = new Set<string>();
    const flat = squash(JSON.stringify(sections));
    for (let i = 0; i + 2 <= flat.length; i += 1) universe.add(flat.slice(i, i + 2));
    for (const line of extraParagraphs(source, universe).slice(0, 5)) {
      findings.push({ field: '文件里多出的一段', problem: '这一段不在定稿里', found: line });
    }
  }

  return { format, ok: findings.length === 0, findings, radicals, replacementChars };
}

export async function checkFile(buffer: Buffer, sections: ResumeSection[], kind: 'docx' | 'pdf'): Promise<FileCheck> {
  try {
    const { docxText, pdfText, pdfRawToUnicodeRadicals } = await import('./export-text');
    const content = kind === 'docx' ? docxText(buffer) : await pdfText(buffer);
    const rawRadicals = kind === 'pdf' ? pdfRawToUnicodeRadicals(buffer) : 0;
    return inspectText(content, sections, kind, rawRadicals);
  } catch (error) {
    console.error('[career] file check could not read the file:', error);
    return inspectText('', sections, 'unreadable');
  }
}

/**
 * Generates a standardized ATS-friendly resume filename following PM best practices:
 * `目标岗位-姓名-经验标签.pdf`
 */
export function suggestExportFilename(input: {
  targetTitle?: string;
  name?: string;
  highlight?: string;
  ext?: '.pdf' | '.docx';
}): string {
  const safe = (s?: string) => (s ?? '').replace(/[\\/:*?"<>|\r\n]+/g, '').trim().slice(0, 32);
  const parts = [safe(input.targetTitle), safe(input.name), safe(input.highlight)].filter(Boolean);
  const stem = parts.length > 0 ? parts.join('-') : '简历定稿';
  return `${stem}${input.ext ?? '.pdf'}`;
}

/**
 * Non-blocking PM resume hygiene hints derived from 36-sample benchmark (one-page density, filler words).
 */
export function checkResumeDensityWarnings(sections: ResumeSection[], pageCount: number): string[] {
  const warnings: string[] = [];
  if (pageCount > 1) {
    warnings.push(`当前导出共 ${pageCount} 页（若工作年限在 5 年以内，建议精简保留在 1 页 A4 内以提升 15 秒首屏通过率）`);
  }
  const flatText = JSON.stringify(sections);
  const fillerHits = ['性格开朗', '抗压能力强', '热爱产品事业'].filter((w) => flatText.includes(w));
  if (fillerHits.length > 0) {
    warnings.push(`检测到通用自我评价套话（${fillerHits.join('、')}），建议替换为可验证的业务或项目事实`);
  }
  return warnings;
}
