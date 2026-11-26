import { generateText, type LanguageModel } from 'ai';
import { conceptsOf } from './lexicon';
import { detectDelivery, extractNumbers, similarity } from './text';
import type { Fact, Requirement } from './types';

/**
 * Model-assisted matching and rewording, and the checks that keep it honest.
 *
 * The model is shown the confirmed paragraphs and the job's sentences and asked
 * which paragraphs answer which sentence, reworded for that sentence. Every
 * suggestion is then checked against the original paragraph before it is
 * used: figures and units, negations, scope words and the delivery state
 * (prototype / pilot / live) must be exactly what the original says. A
 * suggestion that fails any check is dropped and the original sentence is
 * used instead. If the model is unreachable or answers out of format, the
 * whole call degrades to local selection.
 */

export interface Rewrite {
  factId: string;
  requirementId: string;
  text: string;
  reason: string;
}

export interface ModelOutcome {
  accepted: Rewrite[];
  rejected: number;
  note: string;
}

const NEGATION = /不|未|无|没有|否|非/g;
const SCOPE = /全部|所有|零|100%|任何|均|皆/g;

/** True when a rewritten sentence claims exactly what the original claims. */
export function rewriteIsHonest(original: string, rewrite: string): boolean {
  const clean = rewrite.trim();
  if (!clean || /[\r\n]/.test(clean)) return false;
  const ratio = clean.length / Math.max(original.trim().length, 1);
  if (ratio < 0.6 || ratio > 1.6) return false;
  if (extractNumbers(original).sort().join('|') !== extractNumbers(clean).sort().join('|')) return false;
  if ((original.match(NEGATION) ?? []).length !== (clean.match(NEGATION) ?? []).length) return false;
  if ((original.match(SCOPE) ?? []).length !== (clean.match(SCOPE) ?? []).length) return false;
  // 上线 is not 试点 is not 原型: the state of delivery may never change.
  if (detectDelivery(original) !== detectDelivery(clean)) return false;
  // Figures, negations and delivery state all survive a sentence that changed
  // its subject: "整理客服工单" → "主导自动驾驶研发" passes every check above.
  // Wording may change, the thing being talked about may not.
  const before = conceptsOf(original);
  const after = conceptsOf(clean);
  const shared = [...after].filter((concept) => before.has(concept));
  if (after.size > 0 && shared.length === 0 && similarity(original, clean) < 0.35) return false;
  return true;
}

/** Reads the model's answer, keeping only well-formed entries about real paragraphs and sentences. */
export function parseRewrites(
  raw: string,
  factIds: Set<string>,
  requirementIds: Set<string>,
  originals: Map<string, string>,
): { accepted: Rewrite[]; rejected: number; unchanged: number } {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return { accepted: [], rejected: 0, unchanged: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return { accepted: [], rejected: 0, unchanged: 0 };
  }
  if (!Array.isArray(parsed)) return { accepted: [], rejected: 0, unchanged: 0 };
  const accepted: Rewrite[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  let unchanged = 0;
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) {
      rejected++;
      continue;
    }
    const { factId, requirementId, text, reason } = item as Record<string, unknown>;
    if (typeof factId !== 'string' || typeof requirementId !== 'string' || typeof text !== 'string' || typeof reason !== 'string') {
      rejected++;
      continue;
    }
    if (!factIds.has(factId) || !requirementIds.has(requirementId) || seen.has(factId)) {
      rejected++;
      continue;
    }
    const original = originals.get(factId);
    if (original === undefined || !rewriteIsHonest(original, text)) {
      rejected++;
      continue;
    }
    // A suggestion that comes back word for word is the original, not a rewrite.
    if (text.trim() === original.trim()) {
      unchanged++;
      continue;
    }
    seen.add(factId);
    accepted.push({ factId, requirementId, text: text.trim(), reason: reason.trim().slice(0, 300) });
  }
  return { accepted, rejected, unchanged };
}

function buildPrompt(facts: Fact[], requirements: Requirement[]): string {
  const paragraphs = facts.map((fact) => ({ id: fact.id, experience: fact.group, text: fact.text, delivery: fact.delivery }));
  const sentences = requirements.map((requirement) => ({ id: requirement.id, kind: requirement.kind, text: requirement.text }));
  return [
    '你在帮一位求职者把已确认的简历段落对应到招聘要求，并改写句子。',
    '规则：',
    '1. 只能使用给定段落里的信息，不得新增事实、数字、客户名或成果。',
    '2. 数字与单位、否定词、范围词（全部/任何/零）必须与原句完全一致。',
    '3. 不得改变交付状态：原文是原型/方案/试点的，不得写成上线或部署。',
    '4. 每个段落最多输出一次；只输出你有把握的对应。',
    '5. 只输出 JSON 数组，不要解释。每个元素形如',
    '   {"factId":"段落 id","requirementId":"要求 id","text":"改写后的句子","reason":"一句话说明为何对应"}',
    '',
    '招聘要求：',
    JSON.stringify(sentences, null, 1),
    '',
    '简历段落：',
    JSON.stringify(paragraphs, null, 1),
  ].join('\n');
}

/** Asks the model for matches and rewrites. Never throws: any failure is reported in the outcome. */
export async function suggestRewrites(
  model: LanguageModel,
  facts: Fact[],
  requirements: Requirement[],
): Promise<ModelOutcome> {
  if (facts.length === 0 || requirements.length === 0) {
    return { accepted: [], rejected: 0, note: '没有可发送给模型的段落' };
  }
  // Suggestions are asked for experience paragraphs only; anything else the caller passed is left out.
  const paragraphs = facts.filter((fact) => fact.kind === 'bullet');
  const originals = new Map(paragraphs.map((fact) => [fact.id, fact.text]));
  if (paragraphs.length === 0) return { accepted: [], rejected: 0, note: '没有可发送给模型的段落' };
  try {
    const result = await generateText({
      model,
      prompt: buildPrompt(paragraphs, requirements),
      abortSignal: AbortSignal.timeout(45000),
    });
    const { accepted, rejected, unchanged } = parseRewrites(result.text, new Set(paragraphs.map((fact) => fact.id)), new Set(requirements.map((r) => r.id)), originals);
    return {
      accepted,
      rejected,
      note:
        accepted.length === 0 && rejected === 0 && unchanged === 0
          ? '模型未返回可用结果，已按原文选材'
          : `模型建议 ${accepted.length} 句，${rejected} 句未通过核对、保留原文${unchanged > 0 ? `，${unchanged} 句模型建议保持原文` : ''}`,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'Error';
    return { accepted: [], rejected: 0, note: `模型调用失败（${reason === 'TimeoutError' ? '超时' : '错误'}），已按原文完成本地选材` };
  }
}
