import { conceptsOf } from './lexicon';
import { normalize, stableFactId, squash } from './text';
import type { Requirement } from './types';

/**
 * Cuts a job description into the sentences it is actually written in.
 *
 * A requirement is always the recruiter's own sentence, kept whole: "基于客户
 * 反馈迭代客服产品" has to stay one clause, because pulling "AI" or "客服"
 * out of it would lose who does what for whom, and that is what decides
 * which experience answers it.
 */

/** Headings that tell whether what follows is the job's duties or what it demands. */
const DUTY_HEADING = /岗位描述|岗位职责|工作职责|职位描述|职责描述|工作内容|你将负责|responsibilities|duties/i;
// A heading is a label and nothing else. "经验" or "技能" inside a sentence
// ("至少五年采购经验") is content, so each alternative has to match the whole
// line — otherwise the sentence is swallowed and the requirement disappears.
const REQUIREMENT_HEADING =
  /^(?:任职要求|职位要求|岗位要求|任职资格|技能要求|经验要求|学历要求|要求|职位描述|岗位职责|工作职责|职责描述|工作内容|qualifications?|requirements?|skills?)$/i;

/** List markers and label prefixes are not part of the sentence: `3. `, `· `, `经验：`. */
const LEAD = /^(?:[（(]?\d{1,2}[）).、.]|[·•・\-–—*]|[一二三四五六七八九十]+、)\s*/;
const LABEL = /^(?:岗位)?(?:职责描述|任职要求|职位要求|岗位职责|工作职责|岗位描述|职位描述|技能要求?|经验要求?|学历要求?|任职资格|技能|经验|学历|要求|职责|其他|加分项|优先条件)\s*[：:]\s*/;

const BOILERPLATE = /^(?:职责描述|任职要求|职位要求|岗位职责|工作职责|岗位描述|职位描述|工作地点|薪资待遇|简历投递|联系方式|机会编号|薪资面议)*$/;

const BONUS_RE = /优先|加分|更好|尤佳|优于|plus|preferred|a plus/i;
const BONUS_LABEL_RE = /^(?:加分项|优先条件)\s*[：:]\s*/;
const REQ_LABEL_RE = /^(?:任职要求|职位要求|岗位要求|任职资格|技能要求?|经验要求?|学历要求?|要求)\s*[：:]\s*/;
const DUTY_LABEL_RE = /^(?:岗位)?(?:职责描述|岗位职责|工作职责|岗位描述|职位描述|职责)\s*[：:]\s*/;

function classify(clause: string, underRequirements: boolean | null, forceBonus = false): Requirement['kind'] {
  if (forceBonus || BONUS_RE.test(clause)) return '加分项';
  const mandatory =
    underRequirements === true ||
    /年以上|年经验|工作经验|学历|本科|硕士|博士|精通|熟练|熟悉|掌握|具备|要求|必须|至少|不低于|能够独立/.test(clause);
  return mandatory ? '硬性要求' : '职责';
}

/**
 * Splits one block of text into sentences at full stops, semicolons and line ends,
 * and further isolates comma-separated bonus clauses (e.g. `必须有三年经验，有 WMS 经验优先`)
 * without fragmenting ordinary comma lists (e.g. `熟悉 Python，SQL`).
 */
function sentences(block: string): string[] {
  const base = block
    .split(/\r?\n|(?<=[。；;！？])|(?<=[。；;]\s*[”」）])/)
    .map((raw) => squash(raw.replace(LEAD, '').replace(LABEL, '')))
    .filter((raw) => raw.length > 0);

  const out: string[] = [];
  for (const item of base) {
    if (!/[，,]/.test(item) || !BONUS_RE.test(item)) {
      out.push(item);
      continue;
    }
    const parts = item
      .split(/[，,]\s*/)
      .map((p) => squash(p))
      .filter((p) => p.length > 0);
    if (parts.length <= 1) {
      out.push(item);
      continue;
    }
    // Group adjacent clauses that share the same bonus/non-bonus polarity
    let buf = parts[0];
    let bufBonus = BONUS_RE.test(buf);
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      const partBonus = BONUS_RE.test(part);
      if (partBonus === bufBonus) {
        buf = `${buf}，${part}`;
      } else {
        out.push(buf);
        buf = part;
        bufBonus = partBonus;
      }
    }
    if (buf) out.push(buf);
  }
  return out;
}

export function splitRequirements(jd: string): Requirement[] {
  const requirements: Requirement[] = [];
  const seen = new Set<string>();
  let underRequirements: boolean | null = null;

  for (const rawLine of jd.split(/\r?\n/)) {
    const line = squash(rawLine);
    if (!line) continue;
    // A heading on its own decides how the lines after it are classified. The
    // colon ("任职要求：") belongs to the label, not to its text.
    const label = line.replace(/[：:]+$/, '').trim();
    if (DUTY_HEADING.test(label) && normalize(label).length <= 24 && !/[。；;]/.test(label)) {
      underRequirements = false;
      continue;
    }
    if (REQUIREMENT_HEADING.test(label) && normalize(label).length <= 24 && !/[。；;]/.test(label)) {
      underRequirements = true;
      continue;
    }
    const strippedLead = line.replace(LEAD, '');
    const lineForceBonus = BONUS_LABEL_RE.test(strippedLead);
    const lineUnderReq = REQ_LABEL_RE.test(strippedLead)
      ? true
      : DUTY_LABEL_RE.test(strippedLead)
        ? false
        : underRequirements;

    for (const sentence of sentences(line)) {
      const text = sentence.replace(LEAD, '').replace(LABEL, '');
      const compact = normalize(text);
      // Title, salary, city and mailing address are not requirements.
      const notice = /投递|简历发送|邮箱|@\w+|薪资|\d+\s*k\s*[-~]\s*\d+\s*k|\d+\s*[-~]\s*\d+\s*k|面议|工作地点|职责描述|任职要求|职位要求|岗位要求|^[\u4e00-\u9fff]{2,8}\/[\u4e00-\u9fff]{2,8}$/i.test(text);
      if (compact.length < 4 || BOILERPLATE.test(compact) || seen.has(compact) || notice) continue;
      seen.add(compact);
      const kind = classify(text, lineUnderReq, lineForceBonus);
      requirements.push({
        id: stableFactId('requirement', '', 'jd', text),
        kind,
        text,
        concepts: [...conceptsOf(text)],
      });
    }
  }
  return requirements;
}
