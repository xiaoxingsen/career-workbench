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
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function expectations(section: ResumeSection): Expectation {
  const content = section.content as unknown as Record<string, unknown>;
  const tokens: string[] = [];
  const ordered: string[] = [];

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
  items.forEach((item, index) => {
    // The heading is printed as one line, but with separators that differ per
    // template; each part has to be findable on its own.
    for (const key of ['name', 'position', 'company', 'school', 'degree', 'major', 'org']) {
      const value = text(item[key]);
      if (value) tokens.push(value);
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

  return { tokens: [...new Set(tokens.filter(Boolean))], ordered };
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

/**
 * Compares a produced file against the version that was frozen.
 *
 * It reports what a recruiter would notice: a contact detail that is not the
 * one on screen, a paragraph that went missing, two paragraphs that swapped
 * places, a sentence that appears twice, and text the PDF layer cannot search.
 */
export function inspectText(source: string, sections: ResumeSection[], format: FileCheck['format']): FileCheck {
  const findings: FileFinding[] = [];
  const radicals = (source.match(RADICAL) ?? []).length;
  const replacementChars = (source.match(/\ufffd/g) ?? []).length;
  if (format === 'unreadable') {
    return { format, ok: false, findings: [{ field: '整份文件', problem: '未能读取：文件损坏或不是有效的 PDF/DOCX。' }], radicals, replacementChars };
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
  for (const section of sections) {
    if (section.visible === false) continue;
    const heading = section.title ?? '';
    if (heading && section.type !== 'personal_info' && section.type !== 'qrcodes' && find(source, squashed, heading) < 0) {
      findings.push({ field: heading, problem: '文件里找不到这个小节标题（可能只印成了图片）', expected: heading, sectionId: section.id });
    }

    if (section.type === 'personal_info') continue;
    const { tokens, ordered } = expectations(section);
    for (const token of tokens) {
      if (find(source, squashed, token) < 0) {
        findings.push({ field: heading || section.type, problem: '文件里找不到这段正文', expected: token, sectionId: section.id });
      } else if (token.length >= 6 && squashed.split(squash(token)).length - 1 > 1) {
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

  return { format, ok: findings.length === 0, findings, radicals, replacementChars };
}

export async function checkFile(buffer: Buffer, sections: ResumeSection[], kind: 'docx' | 'pdf'): Promise<FileCheck> {
  try {
    const { docxText, pdfText } = await import('./export-text');
    const content = kind === 'docx' ? docxText(buffer) : await pdfText(buffer);
    return inspectText(content, sections, kind);
  } catch (error) {
    console.error('[career] file check could not read the file:', error);
    return inspectText('', sections, 'unreadable');
  }
}
