import { generateText, type LanguageModel } from 'ai';
import { conceptsOf } from './lexicon';
import { detectDelivery, extractNumbers, similarity } from './text';
import type { Fact, ProposalRiskFlag, ProposalStyle, Requirement, RewriteProposal } from './types';

/**
 * Model-assisted matching and rewording, and the checks that keep it honest.
 *
 * Every AI rewrite becomes a human-reviewed proposal card first: figures and
 * units, negations, scope words, delivery state (prototype / pilot / live),
 * role claims (参与 vs 主导), and ownership (团队 vs 个人) are inspected and
 * surfaced as red risk flags. Nothing enters the draft automatically until
 * the user explicitly accepts or edits it.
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
const PASSIVE_ROLE = /参与|协助|配合|支持|辅助|学习|了解/;
const LEAD_ROLE = /主导|牵头|独立负责|全面负责|统筹|发起/;
const TEAM_OWNER = /团队|部门|项目组|小组|协同|联合|整体/;
const SOLO_OWNER = /个人|本人独立|独立完成|独立实现|个人达成|独自/;

/**
 * Inspects a proposed rewrite against the original fact and returns every
 * honesty / exaggeration risk flag found (numbers, negations, scope, delivery
 * escalation, role escalation, ownership escalation, topic drift, skill fusion).
 */
export function inspectRewriteRisks(
  original: string,
  rewrite: string,
  options: { isSkillFusion?: boolean } = {},
): ProposalRiskFlag[] {
  const flags: ProposalRiskFlag[] = [];
  const clean = rewrite.trim();
  const orig = original.trim();
  if (!clean) {
    flags.push({ code: 'topic_drift', label: '内容为空', detail: '建议文本为空。' });
    return flags;
  }

  if (extractNumbers(orig).sort().join('|') !== extractNumbers(clean).sort().join('|')) {
    flags.push({
      code: 'number_changed',
      label: '数字或单位变动',
      detail: '改写后的数字、百分比或单位与原句不完全一致，请核对真实数据。',
    });
  }
  if ((orig.match(NEGATION) ?? []).length !== (clean.match(NEGATION) ?? []).length) {
    flags.push({
      code: 'negation_changed',
      label: '否定词变动',
      detail: '改写增减了否定词，可能颠倒原本的事实结论。',
    });
  }
  if ((orig.match(SCOPE) ?? []).length !== (clean.match(SCOPE) ?? []).length) {
    flags.push({
      code: 'scope_changed',
      label: '范围词变动',
      detail: '改写增减了「全部/所有/零/100%」等绝对范围词。',
    });
  }
  const origDelivery = detectDelivery(orig);
  const nextDelivery = detectDelivery(clean);
  if (origDelivery !== nextDelivery) {
    flags.push({
      code: 'delivery_upgraded',
      label: '交付状态变化',
      detail: `原句交付状态为「${origDelivery}」，改写后变为「${nextDelivery}」（例如试点/方案不得写成已上线）。`,
    });
  }
  if (PASSIVE_ROLE.test(orig) && !LEAD_ROLE.test(orig) && LEAD_ROLE.test(clean)) {
    flags.push({
      code: 'role_upgraded',
      label: '职责夸大（参与 → 主导）',
      detail: '原句表述为参与/协助，改写出现了「主导/牵头/独立负责」等强主导词，请注意面试追问口径。',
    });
  }
  if (TEAM_OWNER.test(orig) && !SOLO_OWNER.test(orig) && SOLO_OWNER.test(clean)) {
    flags.push({
      code: 'ownership_upgraded',
      label: '归属夸大（团队 → 个人）',
      detail: '原句描述团队或协作成果，改写将其归为个人独立达成，请确认个人真实贡献边界。',
    });
  }
  const before = conceptsOf(orig);
  const after = conceptsOf(clean);
  const shared = [...after].filter((concept) => before.has(concept));
  if (!options.isSkillFusion && after.size > 0 && shared.length === 0 && similarity(orig, clean) < 0.35) {
    flags.push({
      code: 'topic_drift',
      label: '主题偏离原句',
      detail: '改写与原句核心业务概念重叠过低，可能引入了原句没有的新经历。',
    });
  }
  if (options.isSkillFusion) {
    flags.push({
      code: 'cross_time_skill_fusion',
      label: '新技能融入过往履历',
      detail: '该建议将近期新学技能融进了过往经历表达，采纳前请确认面试时能自圆其说，建议顺手「拿这句练面试」。',
    });
  }
  return flags;
}

/** True when a rewritten sentence claims exactly what the original claims. */
export function rewriteIsHonest(original: string, rewrite: string): boolean {
  const clean = rewrite.trim();
  if (!clean || /[\r\n]/.test(clean)) return false;
  const ratio = clean.length / Math.max(original.trim().length, 1);
  if (ratio < 0.6 || ratio > 1.6) return false;
  const flags = inspectRewriteRisks(original, clean);
  return flags.length === 0;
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
    if (text.trim() === original.trim()) {
      unchanged++;
      continue;
    }
    seen.add(factId);
    accepted.push({ factId, requirementId, text: text.trim(), reason: reason.trim().slice(0, 300) });
  }
  return { accepted, rejected, unchanged };
}

function parseRawProposalArray(raw: string): Array<{ factId?: string; requirementId?: string; text?: string; reason?: string }> {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function buildPrompt(facts: Fact[], requirements: Requirement[]): string {
  const paragraphs = facts.map((fact) => ({ id: fact.id, experience: fact.group, text: fact.text, delivery: fact.delivery }));
  const sentences = requirements.map((requirement) => ({ id: requirement.id, kind: requirement.kind, text: requirement.text }));
  return [
    '你在帮一位求职者把已确认的简历段落对应到招聘要求，并改写句子。',
    '规则：',
    '1. 只能使用给定段落里的信息，不得新增事实、数字、客户名或成果。',
    '2. 数字与单位、否定词、范围词（全部/任何/零）必须与原句完全一致；参与不能写成主导，试点/方案不能写成已上线，团队成绩不能写成个人独立达成。',
    '3. 每个段落最多输出一次；只输出你有把握的对应。',
    '4. 只输出 JSON 数组，不要解释。每个元素形如',
    '   {"factId":"段落 id","requirementId":"要求 id","text":"改写后的句子","reason":"一句话说明为何对应与修改点"}',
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

/**
 * Generates human-reviewed proposal cards for a batch of bullets.
 * Unlike `suggestRewrites`, flagged proposals are STILL surfaced with explicit
 * `riskFlags` so the user can see, inspect, edit or reject them one by one.
 */
export async function suggestBatchProposals(
  model: LanguageModel,
  facts: Fact[],
  requirements: Requirement[],
): Promise<{ proposals: RewriteProposal[]; note: string }> {
  const paragraphs = facts.filter((fact) => fact.kind === 'bullet');
  if (paragraphs.length === 0 || requirements.length === 0) {
    return { proposals: [], note: '没有可生成改写建议的段落或要求' };
  }
  const byFact = new Map(paragraphs.map((f) => [f.id, f]));
  const reqIds = new Set(requirements.map((r) => r.id));
  try {
    const result = await generateText({
      model,
      prompt: buildPrompt(paragraphs, requirements),
      abortSignal: AbortSignal.timeout(45000),
    });
    const rawItems = parseRawProposalArray(result.text);
    const seen = new Set<string>();
    const proposals: RewriteProposal[] = [];
    for (const item of rawItems) {
      if (typeof item.factId !== 'string' || typeof item.text !== 'string') continue;
      const fact = byFact.get(item.factId);
      if (!fact || seen.has(fact.id)) continue;
      const clean = item.text.trim();
      if (!clean || clean === fact.text.trim()) continue;
      seen.add(fact.id);
      proposals.push({
        id: crypto.randomUUID(),
        factId: fact.id,
        requirementId: typeof item.requirementId === 'string' && reqIds.has(item.requirementId) ? item.requirementId : undefined,
        style: 'batch',
        section: fact.section,
        group: fact.group,
        original: fact.text,
        suggested: clean,
        reason: typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim().slice(0, 300) : '贴合目标岗位要求优化表达',
        riskFlags: inspectRewriteRisks(fact.text, clean),
        status: 'pending',
      });
    }
    const flagged = proposals.filter((p) => p.riskFlags.length > 0).length;
    return {
      proposals,
      note:
        proposals.length === 0
          ? '模型未返回新的改写建议'
          : `已生成 ${proposals.length} 条待审改写建议${flagged > 0 ? `（其中 ${flagged} 条带红标风险提示）` : ''}，请逐条确认`,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'Error';
    return { proposals: [], note: `生成改写提案失败（${reason === 'TimeoutError' ? '超时' : '错误'}）` };
  }
}

const STYLE_INSTRUCTIONS: Record<Exclude<ProposalStyle, 'batch' | 'skill_fusion'>, string> = {
  clear: '精炼去冗余，保留核心动作、范围和数字，使其更干脆利落',
  quantify: '突出已有数字、规模、频次或效率结果（绝对不能编造新数字；若原句无数字则强化客观范围与交付物）',
  star: '按 STAR（情境/任务-行动-结果）逻辑梳理因果链，不新增虚构细节',
  jd: '贴合目标岗位 JD 用词与考察重点调整表述，不夸大职责边界',
};

/** Generates a single-bullet styled rewrite proposal card for human review. */
export async function suggestSingleProposal(
  model: LanguageModel,
  fact: Fact,
  style: Exclude<ProposalStyle, 'batch' | 'skill_fusion'>,
  jobContext: { company: string; title: string; jd: string },
): Promise<RewriteProposal> {
  const prompt = [
    `你在协助求职者改写一条简历句子，目标岗位是「${jobContext.company} · ${jobContext.title}」。`,
    `改写风格要求：${STYLE_INSTRUCTIONS[style]}`,
    '严格约束：不得虚构数字、不得把参与写成主导、不得把试点/方案写成已上线、不得把团队成绩写成个人独立达成。',
    '只输出一个 JSON 对象：{"text":"改写后的句子","reason":"一句话说明修改理由"}',
    '',
    `原句：${fact.text}`,
    `所属经历：${fact.group}`,
    `岗位 JD 摘要：${jobContext.jd.slice(0, 800)}`,
  ].join('\n');

  const result = await generateText({
    model,
    prompt,
    abortSignal: AbortSignal.timeout(30000),
  });
  const start = result.text.indexOf('{');
  const end = result.text.lastIndexOf('}');
  let text = '';
  let reason = STYLE_INSTRUCTIONS[style];
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(result.text.slice(start, end + 1)) as { text?: string; reason?: string };
      if (typeof parsed.text === 'string') text = parsed.text.trim();
      if (typeof parsed.reason === 'string' && parsed.reason.trim()) reason = parsed.reason.trim().slice(0, 300);
    } catch {
      // fall through
    }
  }
  if (!text) text = fact.text;
  return {
    id: crypto.randomUUID(),
    factId: fact.id,
    style,
    section: fact.section,
    group: fact.group,
    original: fact.text,
    suggested: text,
    reason,
    riskFlags: inspectRewriteRisks(fact.text, text),
    status: 'pending',
  };
}

/**
 * Generates proposals that fuse a newly learned skill + practice notes into
 * a target draft (covering skills, new demo bullets, AND past experiences with
 * explicit `cross_time_skill_fusion` soft-warning flags).
 */
export async function suggestSkillFusionProposals(
  model: LanguageModel | undefined,
  input: {
    skillName: string;
    learnedText: string;
    learnedFactId?: string;
    targetFacts: Fact[];
    job: { company: string; title: string; jd: string; requirements: Requirement[] };
  },
): Promise<RewriteProposal[]> {
  const candidates = input.targetFacts.filter(
    (fact) => fact.kind === 'bullet' && (fact.section === '专业技能' || fact.section === '工作经历' || fact.section === '项目经历' || fact.section === '实习经历'),
  );
  if (candidates.length === 0) return [];

  if (!model) {
    // Offline/no-API-key fallback: generate clean structured proposals without fabricating LLM prose.
    const proposals: RewriteProposal[] = [];
    const skillFact = candidates.find((f) => f.section === '专业技能');
    if (skillFact && !skillFact.text.toLowerCase().includes(input.skillName.toLowerCase())) {
      const suggested = `${skillFact.text.replace(/[。；;]+$/, '')}；掌握${input.skillName}`;
      proposals.push({
        id: crypto.randomUUID(),
        factId: skillFact.id,
        style: 'skill_fusion',
        section: skillFact.section,
        group: skillFact.group,
        original: skillFact.text,
        suggested,
        reason: `将新学技能「${input.skillName}」补充到专业技能栏`,
        riskFlags: inspectRewriteRisks(skillFact.text, suggested),
        status: 'pending',
      });
    }
    const expFact = candidates.find((f) => f.section === '工作经历' || f.section === '项目经历');
    if (expFact) {
      const suggested = `${expFact.text.replace(/[。；;]+$/, '')}（结合${input.skillName}实践优化分析方法）。`;
      proposals.push({
        id: crypto.randomUUID(),
        factId: expFact.id,
        style: 'skill_fusion',
        section: expFact.section,
        group: expFact.group,
        original: expFact.text,
        suggested,
        reason: `结合新学技能「${input.skillName}」与「${input.job.title}」要求重构过往相关履历表达`,
        riskFlags: inspectRewriteRisks(expFact.text, suggested, { isSkillFusion: true }),
        status: 'pending',
      });
    }
    return proposals;
  }

  const prompt = [
    `求职者刚学习并掌握了新技能「${input.skillName}」，学习/实践记录为：${input.learnedText}`,
    `目标岗位：「${input.job.company} · ${input.job.title}」`,
    '请根据目标岗位要求，从以下简历段落中选择 2-4 条（可涵盖专业技能、项目经历或过往工作履历），生成融合更新提案卡。',
    '注意：请保留原有事实与真实数字；对过往经历的重构将在前端自动加上「新技能融入过往履历」红标供本人核准。',
    '只输出 JSON 数组，每项为：{"factId":"段落id","text":"更新后的句子","reason":"为何结合新技能这样改"}',
    '',
    '岗位要求：',
    JSON.stringify(input.job.requirements.slice(0, 10).map((r) => ({ kind: r.kind, text: r.text }))),
    '',
    '可改写段落：',
    JSON.stringify(candidates.slice(0, 12).map((f) => ({ id: f.id, section: f.section, group: f.group, text: f.text }))),
  ].join('\n');

  try {
    const result = await generateText({
      model,
      prompt,
      abortSignal: AbortSignal.timeout(45000),
    });
    const byId = new Map(candidates.map((f) => [f.id, f]));
    const out: RewriteProposal[] = [];
    const seen = new Set<string>();
    for (const item of parseRawProposalArray(result.text)) {
      if (typeof item.factId !== 'string' || typeof item.text !== 'string') continue;
      const fact = byId.get(item.factId);
      if (!fact || seen.has(fact.id)) continue;
      const clean = item.text.trim();
      if (!clean || clean === fact.text.trim()) continue;
      seen.add(fact.id);
      const isPastExp = fact.section !== '专业技能';
      out.push({
        id: crypto.randomUUID(),
        factId: fact.id,
        style: 'skill_fusion',
        section: fact.section,
        group: fact.group,
        original: fact.text,
        suggested: clean,
        reason: typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim().slice(0, 300) : `结合新学技能「${input.skillName}」优化表达`,
        riskFlags: inspectRewriteRisks(fact.text, clean, { isSkillFusion: isPastExp }),
        status: 'pending',
      });
    }
    return out;
  } catch {
    return [];
  }
}
