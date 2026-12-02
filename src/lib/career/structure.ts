import { detectDelivery, extractNumbers, normalize, parseDateRange, stableFactId, squash } from './text';
import type { DocLine } from './doc-lines';
import type { EntryMeta, Fact, FactKind, FactSource } from './types';

/**
 * Turns document lines into paragraphs with a section, an experience group and
 * a kind. This is where a résumé's shape is guessed from its wording, so every
 * rule below is about what résumés look like in print:
 *
 *  - a section title is a short line naming a known section (教育背景, 工作经历…);
 *  - inside a section, a line that carries a date range, is printed bold, comes
 *    from a table row or is short and punctuation-free is the heading of one
 *    experience; a heading right behind another heading is its subtitle;
 *  - everything else is a bullet of the experience above it.
 */

export const SECTION_ALIASES: Record<string, string[]> = {
  基本信息: ['基本信息', '个人信息', '联系方式', '个人资料', '基本信息与联系方式'],
  个人简介: ['个人简介', '自我评价', '个人总结', '简介', '个人概述', 'summary', 'about'],
  求职意向: ['求职意向', '求职意向与职业方向', '职业方向'],
  专业技能: ['专业技能', '核心技能', '技能特长', '技能', '个人技能', '能力标签'],
  工作经历: ['工作经历', '工作经验', '工作履历', '职业经历'],
  实习经历: ['实习经历', '实习经验', '实习'],
  项目经历: ['项目经历', '项目经验', '项目', '项目与科研经历', '项目 / 科研经历', '项目/科研经历', '实践经历'],
  科研经历: ['科研经历', '科研成果', '科研', '论文', '论文与科研', '学术经历'],
  荣誉奖项: ['荣誉奖项', '竞赛与荣誉', '竞赛', '获奖经历', '所获奖项', '荣誉', '奖项', '竞赛经历'],
  教育背景: ['教育背景', '教育经历', '教育信息', '学历'],
  证书: ['证书', '资格证书', '认证', '证书与认证'],
  补充说明: ['补充说明', '其他', '其他信息', '附加信息'],
};

/** Sections that have no experiences inside them: every paragraph is its own entry. */
export const FLAT_SECTIONS = new Set(['个人简介', '求职意向', '专业技能', '证书', '补充说明']);

const ALIAS_LOOKUP = new Map<string, string>();
for (const [canonical, aliases] of Object.entries(SECTION_ALIASES)) {
  for (const alias of aliases) ALIAS_LOOKUP.set(normalize(alias), canonical);
}

export function canonicalSection(name: string): string {
  return ALIAS_LOOKUP.get(normalize(name)) ?? squash(name);
}

/** `教育背景 EDUCATION` and `教育背景` name the same section. */
export function matchSectionTitle(text: string): string | null {
  const compact = normalize(text);
  const direct = ALIAS_LOOKUP.get(compact);
  if (direct) return direct;
  for (const [alias, canonical] of ALIAS_LOOKUP) {
    if (compact.startsWith(alias) && compact.length <= alias.length + 10) return canonical;
  }
  return null;
}

const BULLET_PREFIX = /^\s*(?:[⚫•·▪■●◆◦‣▶▸＊*＋+①-⑳]|[（(]?\d{1,2}[）)、]|\d{1,2}\.(?!\d)|[-–—]\s)/;
const LABELLED_BULLET = /^[^\s：:|｜]{2,14}[：:]\s*\S/;
const TERMINAL = /[。；;！？!?]$/;

export interface DraftFact {
  section: string;
  group: string;
  kind: FactKind;
  text: string;
  sources: FactSource[];
  entry?: EntryMeta;
}

export interface StructureResult {
  facts: DraftFact[];
  warnings: string[];
}


/** `产品经理｜顺丰速运深莞区　2025.07 – 2026.02` → its parts, whichever order they were printed in. */
/** A heading that says the stint was an internship, e.g. `售前工程师（实习）| 深圳交投科技`. */
const INTERNSHIP_HEADING = /实习|Intern(?:ship)?\b/i;

export function parseEntryMeta(header: string): EntryMeta | null {
  const range = parseDateRange(header);
  if (!range) return null;
  const internship = INTERNSHIP_HEADING.test(header) || undefined;
  const rest = squash(header.replace(DATE_RANGE_SOURCE, ' ')).replace(/｜|\|/g, '｜');
  let parts = rest.split(/[｜　]|\s{2,}/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 1) parts = splitGlued(parts[0]);
  if (parts.length === 0) {
    return { org: '', title: '', start: range.start, end: range.end, current: range.current, internship };
  }
  // The organisation is whichever part names one; what is left of that part and
  // the other parts are the title ("交通运输（智能交通方向） 硕士｜深圳大学").
  const orgPart = parts.findIndex((part) => findOrg(part));
  if (orgPart < 0) return { org: '', title: parts.join(' '), start: range.start, end: range.end, current: range.current, internship };
  const org = findOrg(parts[orgPart])!.org;
  const remainder = parts[orgPart].replace(org, ' ').trim();
  const titlePieces = [...parts.filter((_, index) => index !== orgPart), remainder].filter(Boolean);
  const title = titlePieces.filter((piece, index) => titlePieces.findIndex((other) => normalize(other) === normalize(piece)) === index).join(' ');
  return { org, title, start: range.start, end: range.end, current: range.current, internship };
}

const DATE_RANGE_SOURCE =
  /\d{4}\s*[./年-]\s*(\d{1,2})?\s*[月.]?\s*[-—–~～至到]+\s*(?:\d{4}\s*[./年-]\s*(\d{1,2})?\s*[月.]?|至今|现在|今|present|now)/i;

/**
 * An organisation as printed in a heading, as the *shortest* name it can be.
 *
 * The first match is taken left to right, so a job title in front of the name
 * never becomes part of it: in "售前工程师（实习）深圳交投科技有限公司"
 * the bracket stops the name from starting any earlier than "深圳交投".
 * Names with a bracket of their own ("游隼智能（深圳）有限公司") are tried
 * afterwards, so the bracket rule cannot swallow them.
 */
const ORG_PATTERNS: RegExp[] = [
  /[\u4e00-\u9fff]{2,12}(?:科技有限公司|股份有限公司|有限公司|集团)/,
  /[\u4e00-\u9fff]{2}速运[\u4e00-\u9fff]*/,
  /[\u4e00-\u9fff]{2,12}(?:大学|学院|研究院|研究所|银行|事务所)/,
  /[\u4e00-\u9fff（）()]{2,12}(?:科技有限公司|股份有限公司|有限公司|集团)/,
];

function findOrg(text: string): { org: string; start: number } | null {
  for (const source of ORG_PATTERNS) {
    const pattern = new RegExp(source.source, 'y');
    for (let start = 0; start < text.length; start++) {
      const match = pattern.exec(text.slice(start));
      if (!match) continue;
      // A name that opened a bracket it never closed started inside the title.
      const balanced = (match[0].match(/[（(]/g) ?? []).length === (match[0].match(/[）)]/g) ?? []).length;
      // So did one that starts right after a character of the title
      // ("工程师（实习）游隼智能（深圳）有限公司").
      const glued = start > 0 && /[\u4e00-\u9fff]/.test(text[start - 1]);
      if (balanced && !glued) return { org: match[0], start };
    }
  }
  return null;
}

/** `2025.07-2026.02储备网点负责人顺丰速运深莞区` has no separator at all; split before the organisation. */
function splitGlued(text: string): string[] {
  const org = findOrg(text);
  if (!org) return [text];
  return [text.slice(0, org.start).trim(), text.slice(org.start).trim()].filter(Boolean);
}

const FIELD_LABELS =
  '姓名|名字|电话|手机|联系电话|邮箱|电子邮件|邮件|住址|地址|现居|所在地|所在城市|城市|年龄|原籍|籍贯|出生年月|生日|性别|民族|政治面貌|学历|学校|院校|专业|求职意向|意向岗位|微信|个人网站|主页|GitHub|LinkedIn';

function splitLabelled(text: string): { label: string; value: string }[] {
  // A label may be glued to the value before it (住址：广东深圳年龄：27岁), so no
  // separator is required; a known label followed by a colon is the mark.
  const matcher = new RegExp(`(${FIELD_LABELS})\\s*[：:]\\s*`, 'g');
  const marks: { label: string; index: number; end: number }[] = [];
  for (const match of text.matchAll(matcher)) {
    marks.push({ label: match[1], index: match.index! + match[0].indexOf(match[1]), end: match.index! + match[0].length });
  }
  if (marks.length === 0) return [];
  const out: { label: string; value: string }[] = [];
  marks.forEach((mark, index) => {
    const valueEnd = index + 1 < marks.length ? marks[index + 1].index : text.length;
    out.push({ label: mark.label, value: squash(text.slice(mark.end, valueEnd)).replace(/[|｜]+$/, '').trim() });
  });
  return out.filter((field) => field.value);
}

const CANONICAL_FIELD: Record<string, string> = {
  名字: '姓名', 手机: '电话', 联系电话: '电话', 电子邮件: '邮箱', 邮件: '邮箱', 地址: '住址', 现居: '住址',
  所在地: '住址', 所在城市: '住址', 城市: '住址', 原籍: '籍贯', 意向岗位: '求职意向', 主页: '个人网站',
};

function classifyToken(token: string): string {
  if (/^1\d{10}$/.test(token.replace(/[-\s]/g, ''))) return '电话';
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(token)) return '邮箱';
  if (/^\d{1,2}\s*岁$/.test(token)) return '年龄';
  return '其他';
}

function isHeaderLine(line: DocLine, text: string, section: string): boolean {
  if (FLAT_SECTIONS.has(section)) return false;
  // A list item is a paragraph of the experience above it, however short.
  if (line.listItem || TERMINAL.test(text) || BULLET_PREFIX.test(line.text)) return false;
  if (parseDateRange(text)) return true;
  if (line.bold || line.headingLevel || (line.cells?.length ?? 0) >= 2) return true;
  if (LABELLED_BULLET.test(text)) return false;
  const compact = normalize(text);
  if (compact.length <= 36 && !/[，,]/.test(text)) return true;
  // An English title is a heading however long it is.
  const han = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return han / Math.max(text.replace(/\s/g, '').length, 1) < 0.3;
}

const NON_NAME_WORDS = /说明|文档|清单|功能|验证|手册|指南|目录|附录|规范|系统|平台|项目|简历|报告|第\d+|[一二三四五六七八九十]+、/;

function looksLikePersonName(value: string): boolean {
  const clean = squash(value);
  if (!clean || clean.length > 10) return false;
  if (/[：:｜|\d/\\()（）\[\]【】《》.,。；;!?！？]/.test(clean)) return false;
  if (NON_NAME_WORDS.test(clean)) return false;
  return true;
}

export function structureLines(lines: DocLine[], file: string): StructureResult {
  const facts: DraftFact[] = [];
  const warnings: string[] = [];
  let section = '基本信息';
  let group = '基本信息';
  let lastKind: FactKind = 'field';
  let beforeFirstHeading = true;
  let nameAssigned = false;
  // The document title, kept only in case nothing else names the person.
  let titleCandidate: string | null = null;

  const source = (line: DocLine): FactSource[] => [{ file, location: line.location }];

  for (const original of lines) {
    let line = original;
    let text = squash(line.text);
    if (!text) continue;

    // A table cell that starts with a section title carries its own heading.
    // A one-cell table row often holds the section title and its text, spaced apart.
    const leadSource = line.cells && line.cells.length === 1 ? line.cells[0] : line.text;
    const lead = /^(.{2,14}?)\s{2,}|^(.{2,12})[　](?=\S)/.exec(leadSource);
    const embedded = lead ? matchSectionTitle(lead[1] ?? lead[2]) : null;
    if (embedded && lead) {
      const rest = squash(leadSource.slice((lead[1] ?? lead[2]).length));
      line = { ...line, text: rest, cells: undefined };
      text = rest;
      if (!text) {
        section = embedded;
        group = embedded;
        lastKind = 'field';
        beforeFirstHeading = false;
        continue;
      }
      section = embedded;
      group = embedded;
      lastKind = 'field';
      beforeFirstHeading = false;
    }

    // `求职意向：数据分析专员` is a labelled field, not a section heading with
    // its value thrown away. A real heading never has a value glued behind a
    // colon, so the label check comes first.
    const labelledTitle = splitLabelled(text);
    const title = !line.listItem && !LABELLED_BULLET.test(text) ? matchSectionTitle(text) : null;
    if (title && !line.cells && labelledTitle.length === 0) {
      section = title;
      group = title;
      lastKind = 'field';
      beforeFirstHeading = false;
      continue;
    }

    if (section === '基本信息') {
      if (beforeFirstHeading) {
        const labelled = splitLabelled(text);
        if (labelled.length > 0) {
          for (const field of labelled) {
            facts.push({ section, group: CANONICAL_FIELD[field.label] ?? field.label, kind: 'field', text: `${CANONICAL_FIELD[field.label] ?? field.label}：${field.value}`, sources: source(line) });
          }
          continue;
        }
        // A Markdown heading is the document's title, not a person: `# 肖凯简历`
        // used to become `姓名：肖凯简历` and then outrank the real 姓名 line.
        // It is only used as a last resort, below, when no name was labelled.
        if (line.headingLevel) {
          titleCandidate = titleCandidate ?? text;
          continue;
        }
        if (!nameAssigned && looksLikePersonName(text)) {
          nameAssigned = true;
          facts.push({ section, group: '姓名', kind: 'field', text: `姓名：${text}`, sources: source(line) });
          continue;
        }
        // A short, digit-free line under the name is the position sought, never a past title.
        if (!/\d/.test(text) && text.length <= 40 && !NON_NAME_WORDS.test(text)) {
          facts.push({ section, group: '求职意向', kind: 'field', text: `求职意向：${text}`, sources: source(line) });
          continue;
        }
        const tokens = text.split(/[｜|　]|\s{2,}/).map((token) => token.trim()).filter(Boolean);
        if (tokens.length > 1) {
          for (const token of tokens) {
            const label = classifyToken(token);
            facts.push({ section, group: label, kind: 'field', text: `${label}：${token}`, sources: source(line) });
          }
          continue;
        }
      }
      const labelled = splitLabelled(text);
      if (labelled.length > 0) {
        for (const field of labelled) {
          const label = CANONICAL_FIELD[field.label] ?? field.label;
          facts.push({ section, group: label, kind: 'field', text: `${label}：${field.value}`, sources: source(line) });
        }
        continue;
      }
      facts.push({ section, group: '基本信息', kind: 'field', text, sources: source(line) });
      continue;
    }

    if (FLAT_SECTIONS.has(section)) {
      for (const cell of line.cells ?? [line.text]) {
        const value = squash(cell.replace(BULLET_PREFIX, ''));
        if (!value) continue;
        facts.push({ section, group: section, kind: 'bullet', text: value, sources: source(line) });
      }
      lastKind = 'bullet';
      continue;
    }

    // Table rows split into "cell | cell": each cell is its own paragraph.
    if (line.cells && line.cells.length >= 2 && !parseDateRange(text) && !isHeaderLine(line, text, section)) {
      for (const cell of line.cells) {
        const value = squash(cell);
        if (!value) continue;
        facts.push({ section, group, kind: 'bullet', text: value, sources: source(line) });
      }
      lastKind = 'bullet';
      continue;
    }

    if (isHeaderLine(line, text, section)) {
      const startsGroup = lastKind !== 'header' || Boolean(parseDateRange(text)) || Boolean(line.bold && !facts.at(-1)?.entry);
      if (startsGroup) group = text;
      facts.push({ section, group, kind: 'header', text, sources: source(line), entry: parseEntryMeta(text) ?? undefined });
      lastKind = 'header';
      continue;
    }

    const body = text.replace(BULLET_PREFIX, '').trim();
    if (!body) continue;
    facts.push({ section, group, kind: 'bullet', text: body, sources: source(line) });
    lastKind = 'bullet';
  }

  if (facts.length === 0) warnings.push('没有识别出任何段落');
  if (!facts.some((fact) => fact.section === '基本信息' && fact.group === '姓名')) {
    if (titleCandidate && looksLikePersonName(titleCandidate)) {
      // Nothing was labelled 姓名; a bare title such as `# 肖凯` is the only hint.
      facts.unshift({ section: '基本信息', group: '姓名', kind: 'field', text: `姓名：${titleCandidate}`, sources: [{ file, location: '文档标题' }] });
    } else {
      warnings.push('没有识别出姓名，请确认第一行是姓名');
    }
  }
  return { facts, warnings };
}

function stripMarkdownBold(text: string): { clean: string; wholeBold: boolean } {
  const trimmed = text.trim();
  const whole = /^\*\*([^*\n]+)\*\*$/.exec(trimmed);
  if (whole) return { clean: whole[1].trim(), wholeBold: true };
  return { clean: trimmed.replace(/\*\*([^*\n]+)\*\*/g, '$1'), wholeBold: false };
}

function joinIndentedText(previous: string, next: string): string {
  const space = /[A-Za-z0-9)]$/.test(previous) && /^[A-Za-z0-9(]/.test(next) ? ' ' : '';
  return squash(`${previous}${space}${next}`);
}

const TEXT_LIST_MARKER = /^\s*(?:[-*+•●▪■·◆◦‣▶▸]\s+|[①-⑳]\s*|[（(]\d{1,2}[）)]\s*|\d{1,2}[)）、]\s*|\d{1,2}\.(?!\d)\s*)(.+)$/;

/** Text pasted by the user, or a Markdown note: `#` marks a section, `##` an experience, `-` a bullet. */
export function linesFromText(text: string, file: string): DocLine[] {
  const lines: DocLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const body = raw.trim();
    if (!body) return;
    const heading = /^(#{1,4})\s+(.*)$/.exec(body);
    if (heading) {
      const { clean } = stripMarkdownBold(heading[2]);
      lines.push({
        text: squash(clean),
        location: `第 ${index + 1} 行`,
        bold: true,
        headingLevel: Math.min(heading[1].length, 3),
      });
      return;
    }
    const bullet = TEXT_LIST_MARKER.exec(raw);
    if (bullet) {
      const { clean } = stripMarkdownBold(bullet[1]);
      if (!clean) return;
      lines.push({ text: squash(clean), location: `第 ${index + 1} 行`, listItem: true });
      return;
    }
    const { clean, wholeBold } = stripMarkdownBold(body);
    if (!clean) return;
    const prev = lines.at(-1);
    const indented = /^(?:\t| {2,})\S/.test(raw);
    const prevContinues =
      prev &&
      (prev.listItem || (LABELLED_BULLET.test(prev.text) && !TERMINAL.test(prev.text)));
    if (indented && prevContinues && !wholeBold && !LABELLED_BULLET.test(clean) && !matchSectionTitle(clean) && !parseDateRange(clean)) {
      prev.text = joinIndentedText(prev.text, clean);
      return;
    }
    lines.push({ text: squash(clean), location: `第 ${index + 1} 行`, ...(wholeBold ? { bold: true } : {}), listItem: false });
  });
  return lines;
}

const PERSONAL_LABELS: Record<string, string> = {
  fullName: '姓名', jobTitle: '求职意向', email: '邮箱', phone: '电话', location: '住址', wechat: '微信',
  website: '个人网站', github: 'GitHub', linkedin: 'LinkedIn', age: '年龄', gender: '性别', politicalStatus: '政治面貌',
  hometown: '籍贯', yearsOfExperience: '工作年限', educationLevel: '学历',
};

type JsonSection = { type?: string; title?: string; content?: Record<string, unknown> };

/** A JadeAI résumé (JSON export) already has structure; convert it to the same lines. */
export function linesFromJson(resume: { title?: string; sections?: JsonSection[] }, file: string): DocLine[] {
  const lines: DocLine[] = [];
  const add = (text: string, hints: Partial<DocLine> = {}) => {
    if (text.trim()) lines.push({ text: squash(text), location: resume.title ? `「${resume.title}」` : file, ...hints });
  };
  for (const [index, section] of (resume.sections ?? []).entries()) {
    const content = (section.content ?? {}) as Record<string, unknown>;
    const items = (content.items ?? []) as Record<string, unknown>[];
    const heading = section.title || section.type || `第 ${index + 1} 节`;
    add(heading, { bold: true, headingLevel: 1 });
    if (section.type === 'personal_info') {
      for (const [key, label] of Object.entries(PERSONAL_LABELS)) {
        const value = content[key];
        if (typeof value === 'string' && value.trim()) add(`${label}：${value}`);
      }
      continue;
    }
    if (section.type === 'skills') {
      for (const category of (content.categories ?? []) as Record<string, unknown>[]) {
        add(`${category.name}：${((category.skills as string[]) ?? []).join('、')}`, { listItem: true });
      }
      continue;
    }
    if (typeof content.text === 'string') add(content.text, { listItem: true });
    for (const item of items) {
      const period = item.startDate ? `${item.startDate} – ${(item.endDate as string) || '至今'}` : '';
      const head = [item.position, item.company ?? item.institution ?? item.name ?? item.title, item.degree, item.field]
        .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
        .join('｜');
      if (head) add(period ? `${head}　${period}` : head, { bold: true });
      if (typeof item.description === 'string' && item.description.trim()) add(item.description, { listItem: true });
      for (const highlight of (item.highlights as string[]) ?? []) add(highlight, { listItem: true });
    }
  }
  return lines;
}

/** Completes the paragraphs structureLines produced: delivery state, numbers, stable ids. */
export function finalizeFacts(drafts: DraftFact[]): Fact[] {
  return drafts.map((draft) => ({
    // The id leaves the heading out on purpose: the same sentence under two
    // differently worded headings is the same paragraph, and merges by id.
    id: stableFactId(draft.section, '', draft.kind, draft.text),
    section: draft.section,
    group: draft.group,
    block: draft.group,
    kind: draft.kind,
    text: draft.text,
    tags: [],
    confirmed: false,
    delivery: draft.kind === 'bullet' ? detectDelivery(draft.text) : 'unknown',
    numbers: draft.kind === 'bullet' ? extractNumbers(draft.text) : [],
    sources: draft.sources,
    ...(draft.entry ? { entry: draft.entry } : {}),
  }));
}
