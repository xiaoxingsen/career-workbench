import { extractNumbers, stableFactId } from './text';
import type { Fact, FactSource } from './types';

/**
 * Reading a project document into the master résumé.
 *
 * A 使用说明 is not a résumé: its first lines are a table of contents, and most
 * of its paragraphs describe what the software does, not what the reader did.
 * Fed through the résumé reader it produced a person named "姓名：一、功能清单"
 * and twenty-three paragraphs filed under 基本信息 (an independent review
 * caught both). So a project document is read with its own rules:
 *
 *  - only the sections the user authorised are read (功能清单 / 验证状态 by default);
 *  - every paragraph says which of the three things it is — a system function,
 *    the reader's own contribution, or a verification result;
 *  - nothing is confirmed on import. The user decides what counts as theirs.
 */

/** The only sections read by default: what the system does, and what was verified. */
export const DEFAULT_PROJECT_SECTIONS = ['功能清单', '验证状态'];

/** Section the paragraphs land in, so they never look like career history. */
export const PROJECT_SECTION = '项目说明';

export type ProjectRole = '系统功能' | '本人贡献' | '验证结论';

const FIRST_PERSON = /(^|[，。；、\s])(我|本人)\s*(负责|主导|设计|实现|参与|完成|搭建|推动)/;
const VERIFIED = /(验证|测试|用例|通过率|单测|回归|覆盖|验收|联调|已跑通)/;

/** `# 使用说明（V1.0）` / `## 二、功能清单` → the heading text without markers or numbering. */
const headingText = (line: string) =>
  line
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\s*(?:[一二三四五六七八九十]+|\d+)[、.．)]\s*/, '')
    .replace(/[：:]\s*$/, '')
    .trim();

const scalar = (line: string) => line.replace(/^\s*(?:[-*+]\s+|\d+[.、)]\s*)/, '').trim();

/**
 * Reads a project document.
 *
 * `sections` is what the user authorised; a heading outside the list closes
 * reading until an authorised one appears again, so prose sections cannot leak
 * in as facts.
 */
export function parseProjectDoc(
  text: string,
  fileName: string,
  sections: string[] = DEFAULT_PROJECT_SECTIONS,
): { facts: Fact[]; warnings: string[] } {
  const wanted = new Set(sections.map((name) => name.trim()).filter(Boolean));
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);
  let title = '';
  let current = '';
  const facts: Fact[] = [];
  const seen = new Set<string>();

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (/^#{1,6}\s/.test(trimmed)) {
      const level = /^#+/.exec(trimmed)![0].length;
      const name = headingText(trimmed);
      // `## 五、验证状态（V1.0）` is still the 验证状态 section: a trailing
      // version note must not hide it.
      const authorised = [...wanted].find((want) => name === want || name.startsWith(want));
      // The document's own title: the first heading, never a guessed name.
      if (!title && !wanted.has(name) && name.length <= 40 && !/[：:]/.test(name)) title = name;
      if (authorised) {
        current = authorised;
        return;
      }
      // A sub-heading belongs to the section it sits in ("### Feature 1：…").
      // Only a heading at the section level ends the authorised section.
      if (level <= 2) current = '';
      return;
    }
    if (!current) return;
    // Tables carry their header row; rows of dashes carry nothing.
    if (/^[-|:\s]+$/.test(trimmed)) return;
    // A markdown table's first row is its column titles ("功能 | 说明"), not a fact.
    if (trimmed.startsWith('|') && /^\s*\|?[\s:|-]+\|/.test((lines[index + 1] ?? '').trim())) return;
    const cells = trimmed.startsWith('|')
      ? trimmed.split('|').map((cell) => cell.trim()).filter(Boolean)
      : [scalar(trimmed)];
    const body = cells.filter((cell) => cell.length > 1).join(' · ');
    if (!body) return;

    const role: ProjectRole = FIRST_PERSON.test(body) ? '本人贡献' : current === '验证状态' || VERIFIED.test(body) ? '验证结论' : '系统功能';
    const project = title || fileName.replace(/\.[^.]+$/, '');
    const group = `${project}｜${role}`;
    const id = stableFactId(PROJECT_SECTION, group, 'bullet', body);
    if (seen.has(id)) return;
    seen.add(id);
    const source: FactSource = { file: fileName, location: `第 ${index + 1} 行` };
    facts.push({
      id,
      section: PROJECT_SECTION,
      group,
      block: group,
      kind: 'bullet',
      text: body,
      tags: [role],
      // Never confirmed: the document says what the system does, the user says
      // what they did.
      confirmed: false,
      note:
        role === '本人贡献'
          ? '文档里写了这是你做的，导入后仍请你确认范围。'
          : role === '验证结论'
            ? '文档记录的验证结论，待你确认自己能对哪一条负责。'
            : '文档描述的系统功能，未标明由你完成；确认后才进岗位稿。',
      delivery: 'unknown',
      numbers: extractNumbers(body),
      sources: [source],
    });
  });

  if (facts.length === 0) {
    warnings.push(`没有在「${sections.join('」「')}」里读到内容；项目说明只读这两节。`);
  }
  return { facts, warnings };
}

/** True when the file looks like a 使用说明 rather than a résumé, used to warn before a wrong guess. */
export function looksLikeProjectDoc(text: string): boolean {
  const hits = DEFAULT_PROJECT_SECTIONS.filter((name) => new RegExp(`^#{1,6}\\s*.*${name}`, 'm').test(text));
  return hits.length > 0;
}
