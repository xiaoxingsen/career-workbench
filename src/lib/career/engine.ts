import { conceptsOf, GENERIC_CONCEPTS } from './lexicon';
import { containment, normalize, similarity } from './text';
import type { Evidence, Fact, Pick, Requirement } from './types';

/**
 * Local selection: which paragraphs of the master résumé answer this job, in
 * what order, within how much space — without a model.
 *
 * It follows the order the plan prescribes. Requirements come first, kept as
 * the recruiter's whole sentences. Then, for each requirement in turn, the
 * paragraphs that answer it are found: a paragraph answers through the
 * *concepts* it shares with the sentence (see lexicon.ts), weighted by how
 * rare a concept is across the résumé — "客服" says more about fit than
 * "沟通". Evidence is "direct" when a specific concept is shared and
 * "transferable" when only general product work is, and transferable matches
 * rank lower. Only then is space handed out: direct evidence for the
 * must-haves first, then the rest by weight, until the page is full.
 *
 * The company background never decides what is true; it only moves relevant
 * experience up or down between each other. Nothing is reworded here: in
 * local mode every pick quotes the confirmed paragraph as it stands.
 */

export interface TailorInput {
  /** Paragraphs the draft may quote (already confirmed). */
  facts: Fact[];
  requirements: Requirement[];
  /** What the company does, in its own words. Empty when research failed. */
  background: string;
  /**
   * 1 and 2 are page targets: the caller trims to that many pages afterwards,
   * so the selection is kept inside a budget. 0 means "content first": the
   * paragraph caps below stop applying, nothing is dropped for space.
   */
  pages: 0 | 1 | 2;
  /** Paragraphs the user chose by hand; always kept. */
  pinned?: string[];
  /** Paragraphs the user removed; never picked again. */
  removed?: string[];
}

export interface TailorOutput {
  picks: Pick[];
  evidence: Evidence[];
  gaps: string[];
}

/** Bullet characters that fit on one A4 page in the single-column template; the real page count is checked by rendering. */
export const PAGE_BUDGET_CHARS = 1150;
const EVIDENCE_WEIGHT = 1;
const TRANSFERABLE_SHARE = 0.4;
const LEARNING_SHARE = 0.5;
const BACKGROUND_BOOST = 0.35;
const SOFT_SKILLS = '软性素质';
/**
 * Names of products and technologies, as opposed to the name of a company or of
 * its own product: "熟悉 Python" can be checked, "负责 Udesk 智能客服系统" cannot.
 * Only these turn a missing word into a reported gap.
 */
const KNOWN_TOOLS = new Set([
  'python', 'sql', 'mysql', 'postgresql', 'oracle', 'excel', 'vba', 'ppt', 'tableau', 'powerbi',
  'kubernetes', 'k8s', 'docker', 'java', 'javascript', 'typescript', 'golang', 'matlab', 'scala',
  'spark', 'hive', 'hadoop', 'flink', 'axure', 'visio', 'figma', 'sketch', 'xmind', 'jira',
  'confluence', 'git', 'linux', 'aws', 'azure', 'gcp', 'tensorflow', 'pytorch', 'sklearn',
  'pandas', 'numpy', 'react', 'vue',
]);

/** Shingles that say nothing about what a company does; matching on them would rank by filler. */
const FILLER_SHINGLES = new Set([
  '公司', '本公', '主营', '业务', '负责', '相关', '参与', '工作', '产品', '系统', '数据', '项目',
  '管理', '经验', '能力', '熟悉', '了解', '具备', '优先', '团队', '方面', '进行', '通过', '以及',
  '我们', '你们', '服务', '解决', '方案', '设计', '推动', '支持', '完成', '提升', '优化',
  // Fragments of a company name ("…科技有限公司") say who the employer is, not what it does.
  '有限', '限公', '责任', '股份', '集团', '科技', '核心',
  // Where a company sits is not what it does.
  '深圳', '北京', '上海', '广州', '杭州', '成都', '武汉', '苏州', '南京', '东莞', '佛山', '中国',
]);

/**
 * Product and technology names a sentence asks for by name. A concept says the
 * paragraph is about data work; only the word itself says whether that work was
 * done in Python or in a spreadsheet.
 */
const NAMED_TOOL = /[A-Za-z][A-Za-z0-9+#.-]{1,}/g;
const TOOL_STOPWORDS = new Set(['and', 'the', 'for', 'with', 'etc', 'or', 'to', 'of', 'in', 'on', 'ai', 'bi']);

function namedTools(text: string): string[] {
  const found = (text.match(NAMED_TOOL) ?? [])
    .map((raw) => raw.replace(/[.]+$/, ''))
    .filter((raw) => raw.length >= 2 && !TOOL_STOPWORDS.has(raw.toLowerCase()) && KNOWN_TOOLS.has(raw.toLowerCase()));
  return [...new Set(found)];
}

/**
 * Two-character shingles. A catalogue concept is the cleanest signal that a
 * paragraph belongs to the company's field, but the lexicon cannot know every
 * industry; overlapping wording ("仓储配送") still shows it. Without this the
 * background only ever matched when it happened to contain a known concept.
 */
function shingles(text: string): Set<string> {
  const clean = normalize(text).replace(/[^\p{Script=Han}a-z0-9]/gu, ' ');
  const out = new Set<string>();
  for (const chunk of clean.split(/\s+/)) {
    if (!chunk) continue;
    // Words only: two Han characters. Dates ("2023.09") and Latin fragments
    // would otherwise match every paragraph that carries a year.
    for (let i = 0; i + 1 < chunk.length; i += 1) {
      const pair = chunk.slice(i, i + 2);
      if (/^[\u4e00-\u9fff]{2}$/.test(pair)) out.add(pair);
    }
  }
  for (const filler of FILLER_SHINGLES) out.delete(filler);
  return out;
}
const PER_REQUIREMENT: Record<0 | 1 | 2, number> = { 0: Number.POSITIVE_INFINITY, 1: 2, 2: 3 };
const PER_EXPERIENCE: Record<0 | 1 | 2, number> = { 0: Number.POSITIVE_INFINITY, 1: 4, 2: 8 };
const FLAT_COUNT: Record<string, Record<0 | 1 | 2, number>> = {
  个人简介: { 0: Number.POSITIVE_INFINITY, 1: 1, 2: 2 },
  专业技能: { 0: Number.POSITIVE_INFINITY, 1: 2, 2: 4 },
};

const ITEM_SECTIONS = ['工作经历', '实习经历', '项目经历', '科研经历', '荣誉奖项'];
const ALWAYS_KEPT = ['工作经历', '实习经历', '教育背景'];
const EXCLUDED_SECTIONS = new Set(['求职意向', '补充说明']);
const KIND_WEIGHT: Record<Requirement['kind'], number> = { 硬性要求: 1.3, 职责: 1, 加分项: 0.6 };
const SECTION_ORDER = ['基本信息', '个人简介', '专业技能', '工作经历', '实习经历', '项目经历', '科研经历', '荣誉奖项', '教育背景', '补充说明'];

interface Scored {
  fact: Fact;
  /** Requirement id → how much of that sentence this paragraph answers. */
  perRequirement: Map<string, number>;
  /** Weight of the specific (non-generic) concepts this paragraph contributes. */
  direct: number;
  /** Ranking weight: direct evidence in full, transferable at a discount. */
  total: number;
  background: string[];
}

const factText = (fact: Fact) => `${fact.group} ${fact.text} ${fact.tags.join(' ')}`;

export function tailor(input: TailorInput): TailorOutput {
  // Defence in depth: whatever the caller passes, only paragraphs the user
  // confirmed — or ones explicitly marked provisional, which the caller allows
  // for a preview — can be chosen.
  const facts = input.facts.filter((fact) => (fact.confirmed || fact.provisional) && !fact.archived);
  const requirements = input.requirements;
  const pages = input.pages;
  const removed = new Set(input.removed ?? []);
  const pinned = new Set(input.pinned ?? []);

  // How rare each concept is across the résumé.
  const frequency = new Map<string, number>();
  const factConcepts = new Map<string, Fact>();
  for (const fact of facts) factConcepts.set(fact.id, fact);
  const conceptsOfFact = new Map<string, Set<string>>();
  for (const fact of facts) {
    const found = conceptsOf(factText(fact));
    conceptsOfFact.set(fact.id, found);
    for (const concept of found) frequency.set(concept, (frequency.get(concept) ?? 0) + 1);
  }
  const weight = (concept: string) => Math.log(1 + facts.length / (1 + (frequency.get(concept) ?? 0)));
  // What the company does. Generic concepts stay in: "工业现场" is generic
  // across résumés but not across companies, and dropping it left the
  // background with nothing to say about a logistics employer.
  const backgroundConcepts = conceptsOf(input.background);
  const backgroundShingles = shingles(input.background);

  // Temperament ("抗压能力强") cannot be shown by any paragraph, so it neither
  // selects material nor shows up as a gap. A sentence naming a concrete tool
  // ("精通 Kubernetes") IS testable even when the concept lexicon lacks it.
  const substantive = requirements.filter(
    (requirement) =>
      requirement.concepts.some((concept) => concept !== SOFT_SKILLS) || namedTools(requirement.text).length > 0,
  );

  /** Concepts a paragraph shares with a sentence, and their total weight. */
  const shared = (concepts: Set<string>, requirement: Requirement) =>
    requirement.concepts.filter((concept) => concepts.has(concept)).reduce((sum, concept) => sum + weight(concept), 0);
  const isSpecific = (concepts: Set<string>, requirement: Requirement) =>
    requirement.concepts.some((concept) => !GENERIC_CONCEPTS.has(concept) && concepts.has(concept));

  // A line that is only a job title and its organisation is the heading of an
  // experience, not a paragraph of it, whatever a file's layout made of it.
  // Every heading counts here, confirmed or not: they only serve to recognise the line.
  const headingWords = input.facts
    .filter((fact) => fact.kind === 'header' && ITEM_SECTIONS.includes(fact.section))
    .map((fact) => normalize(fact.text).replace(/\d/g, ''));
  const isTitleEcho = (fact: Fact) => {
    const words = normalize(fact.text);
    return fact.text.length <= 20 && !/\d/.test(fact.text) && words.length >= 4 && headingWords.some((heading) => heading.includes(words));
  };
  const bullets = facts.filter((fact) => fact.kind === 'bullet' && !EXCLUDED_SECTIONS.has(fact.section) && !removed.has(fact.id) && !isTitleEcho(fact));
  const scored: Scored[] = bullets.map((fact) => {
    const concepts = conceptsOfFact.get(fact.id) ?? new Set<string>();
    const perRequirement = new Map<string, number>();
    let direct = 0;
    for (const requirement of substantive) {
      const covered = shared(concepts, requirement);
      // Without a recognised concept, shared wording is the only signal.
      const overlap = similarity(requirement.text, fact.text);
      if (requirement.concepts.length === 0) {
        if (overlap >= 0.18) perRequirement.set(requirement.id, overlap);
        continue;
      }
      // Absolute weight, not a share: answering the one specific thing a
      // sentence asks ("客服") is evidence even beside three general words.
      if (covered < EVIDENCE_WEIGHT && overlap * 1.6 < EVIDENCE_WEIGHT) continue;
      const specific = isSpecific(concepts, requirement);
      const score = Math.max(covered, overlap * 1.6);
      // A course, a competition or a practice project answers less than work did; its wording stays as it is.
      const practised = fact.delivery === 'learning' ? LEARNING_SHARE : 1;
      if (specific) direct += score * KIND_WEIGHT[requirement.kind] * practised;
      perRequirement.set(requirement.id, (specific ? score : score * TRANSFERABLE_SHARE) * practised);
    }
    // A paragraph belongs to the company's field when it shares a concept with
    // what the company does, or at least two words of it.
    const conceptMatches = [...concepts].filter((concept) => backgroundConcepts.has(concept));
    const shingleMatches = [...shingles(factText(fact))].filter((shingle) => backgroundShingles.has(shingle));
    const related = [...new Set([...conceptMatches, ...shingleMatches])].slice(0, 3);
    const backgroundWeight =
      conceptMatches.length > 0 || shingleMatches.length >= 2
        ? BACKGROUND_BOOST * (1 + Math.min(related.length - 1, 2) * 0.5)
        : 0;
    const total = substantive.reduce((sum, requirement) => sum + (perRequirement.get(requirement.id) ?? 0) * KIND_WEIGHT[requirement.kind], 0);
    return { fact, perRequirement, direct, total: total + backgroundWeight, background: related };
  });
  const byId = new Map(scored.map((item) => [item.fact.id, item]));

  // What the material proves, requirement by requirement. A sentence counts as
  // directly answered only when one paragraph covers every specific thing it
  // names: having been "on site" says nothing about "robot hardware architecture".
  const specificsOf = (requirement: Requirement) =>
    requirement.concepts.filter((concept) => !GENERIC_CONCEPTS.has(concept) && concept !== SOFT_SKILLS);
  const evidence: Evidence[] = substantive.map((requirement) => {
    const matching = scored.filter((item) => item.perRequirement.has(requirement.id));
    const coveredBy = (item: Scored) => specificsOf(requirement).filter((concept) => (conceptsOfFact.get(item.fact.id) ?? new Set<string>()).has(concept));
    const specific = matching.filter((item) => coveredBy(item).length > 0);
    const factIds = (items: Scored[]) => items.map((item) => item.fact.id);
    const needed = specificsOf(requirement);
    // "Missing" means the résumé never mentions it at all, not that the word
    // matching was too weak to rank it — those are different problems.
    const coveredAnywhere = (concept: string) =>
      facts.some((fact) => (conceptsOfFact.get(fact.id) ?? new Set<string>()).has(concept));
    const missing = needed.filter((concept) => !coveredAnywhere(concept));
    // A tool named in the sentence has to be named in the paragraph: Excel is
    // "data work", but it is not Python, and saying otherwise is a false claim.
    const named = namedTools(requirement.text);
    const namedMissing = named.filter(
      (tool) => !matching.some((item) => factText(item.fact).toLowerCase().includes(tool.toLowerCase())),
    );
    const candidates = [...matching]
      .sort((a, b) => {
        const scoreA = (a.perRequirement.get(requirement.id) ?? 0) + (a.background.length > 0 ? BACKGROUND_BOOST : 0);
        const scoreB = (b.perRequirement.get(requirement.id) ?? 0) + (b.background.length > 0 ? BACKGROUND_BOOST : 0);
        return scoreB - scoreA;
      })
      .slice(0, 6)
      .map((item) => {
        const itemConcepts = conceptsOfFact.get(item.fact.id) ?? new Set<string>();
        const matchedConcepts = requirement.concepts.filter((concept) => itemConcepts.has(concept));
        const directMatch = coveredBy(item).length > 0;
        const reasons: string[] = [];
        if (matchedConcepts.length > 0) reasons.push(`命中概念：${matchedConcepts.slice(0, 3).join('、')}`);
        else reasons.push('语义/关键词相近');
        if (item.background.length > 0) reasons.push(`公司背景加权：${item.background.slice(0, 3).join('、')}`);
        return {
          factId: item.fact.id,
          matchType: (directMatch ? 'direct' : 'transferable') as 'direct' | 'transferable',
          score: Number(((item.perRequirement.get(requirement.id) ?? 0) + (item.background.length > 0 ? BACKGROUND_BOOST : 0)).toFixed(3)),
          matchedConcepts,
          backgroundHits: item.background,
          reason: reasons.join('；'),
        };
      });
    const backgroundInfluenced = candidates.some((candidate) => candidate.backgroundHits.length > 0);
    // Nothing in the material covers anything specific this sentence asks for:
    // wording overlap with a generic paragraph is not evidence, and calling it
    // "transferable" would keep the gap out of sight.
    const uncovered =
      matching.length === 0 ||
      (needed.length > 0 && missing.length === needed.length) ||
      (named.length > 0 && namedMissing.length === named.length);
    if (uncovered) {
      const lacking = [...namedMissing, ...missing];
      return {
        requirementId: requirement.id,
        type: 'gap',
        factIds: [],
        note: lacking.length > 0 ? `待补经历：材料中未找到对应依据（缺：${lacking.join('、')}）` : '待补经历：材料中未找到对应依据',
        candidates: [],
        backgroundInfluenced: false,
      };
    }
    const best = [...specific].sort((a, b) => coveredBy(b).length - coveredBy(a).length)[0];
    if (best && coveredBy(best).length === needed.length) {
      return {
        requirementId: requirement.id,
        type: 'direct',
        factIds: factIds(matching),
        note: `直接经验：${best.fact.text.slice(0, 40)}`,
        candidates,
        backgroundInfluenced,
      };
    }
    return {
      requirementId: requirement.id,
      type: 'transferable',
      factIds: factIds(matching),
      note: [missing, namedMissing].flat().length === 0
        ? '可迁移经验：只有通用的产品工作与之相关'
        : `部分对应：尚无依据——${[...namedMissing, ...missing].join('、')}`,
      candidates,
      backgroundInfluenced,
    };
  });
  // A sentence the lexicon cannot read ("了解 Kubernetes 集群运维") produced no
  // evidence at all; when it still names a tool, its absence is a fact worth
  // reporting rather than silence.
  const gaps = requirements
    .filter((requirement) => {
      const found = evidence.find((item) => item.requirementId === requirement.id);
      if (found) return found.type === 'gap';
      return namedTools(requirement.text).length > 0;
    })
    .map((requirement) => `${requirement.text}（材料中未找到对应经历）`);
  const kindOf = (requirementId: string) => substantive.find((requirement) => requirement.id === requirementId)?.kind ?? '职责';

  const groupsOf = (section: string) => [...new Set(facts.filter((fact) => fact.section === section).map((fact) => fact.group))];
  const sectionOf = new Map<string, string>(facts.map((fact) => [fact.group, fact.section]));

  const picks: Pick[] = [];
  const used = new Set<string>();
  const perGroup = new Map<string, number>();
  /** Every paragraph taken so far: a later step may not add another version of one of them. */
  const claimed: Fact[] = [];
  const perSection = new Map<string, number>();
  // Content first: no character budget at all, so a long master keeps every
  // paragraph the JD actually supports.
  let budget = pages === 0 ? Number.POSITIVE_INFINITY : PAGE_BUDGET_CHARS * pages;
  const requirementText = (id: string) => substantive.find((requirement) => requirement.id === id)?.text.slice(0, 40) ?? '';

  const push = (fact: Fact, item: Scored | undefined, extra?: string) => {
    if (used.has(fact.id)) return false;
    used.add(fact.id);
    budget -= fact.text.length;
    // Only paragraphs count against an experience's share of the page: its heading is always there.
    if (fact.kind !== 'header') {
      perGroup.set(fact.group, (perGroup.get(fact.group) ?? 0) + 1);
      claimed.push(fact);
      perSection.set(fact.section, (perSection.get(fact.section) ?? 0) + 1);
    }
    const requirementIds = item ? [...item.perRequirement.keys()] : [];
    const reasons: string[] = requirementIds.slice(0, 2).map((id) => `回应「${requirementText(id)}」`);
    if (item && item.background.length > 0) reasons.push(`与公司背景相关：${item.background.slice(0, 3).join('、')}`);
    if (extra) reasons.push(extra);
    picks.push({
      factId: fact.id,
      text: fact.text,
      original: fact.text,
      requirementIds,
      reason: reasons.length > 0 ? reasons.join('；') : pinned.has(fact.id) ? '你手动选入' : '基本信息',
    });
    return true;
  };

  /** The heading that names an experience is the one the master named it after; its subtitles come along. */
  const pushHeading = (group: string) => {
    const members = facts.filter((fact) => fact.group === group && fact.kind === 'header' && !removed.has(fact.id));
    const title = members.find((fact) => fact.text === group) ?? members.find((fact) => fact.entry?.org || fact.entry?.start) ?? members[0];
    if (!title) return false;
    const file = title.sources[0]?.file;
    for (const fact of members) {
      const isSubtitle = fact !== title && fact.sources[0]?.file === file && fact.block === title.block && !fact.entry?.org;
      if (fact === title || isSubtitle) push(fact, undefined, isSubtitle ? '经历副标题' : '单位、岗位与时间');
    }
    return true;
  };

  // 1. What every résumé keeps: contact details, every job and every degree.
  //    One line per kind of contact: should two wordings both be quotable, the
  //    confirmed one is used before one that is only provisional.
  const CONTACT_GROUPS = ['姓名', '电话', '邮箱', '住址'];
  for (const group of CONTACT_GROUPS) {
    const candidates = facts.filter((fact) => fact.section === '基本信息' && fact.group === group && !removed.has(fact.id));
    const contact = candidates.find((fact) => fact.confirmed && !fact.provisional) ?? candidates[0];
    if (contact) push(contact, undefined, '联系方式');
  }
  for (const section of ALWAYS_KEPT) {
    for (const group of groupsOf(section)) pushHeading(group);
  }

  // 2. Paragraphs the user chose by hand.
  for (const id of input.pinned ?? []) {
    const item = byId.get(id);
    if (item) push(item.fact, item);
  }

  const room = (item: Scored) =>
    budget >= 0 &&
    (perGroup.get(item.fact.group) ?? 0) < PER_EXPERIENCE[pages] &&
    // One summary and a fixed number of skill lines, however full the page still is.
    (perSection.get(item.fact.section) ?? 0) < (FLAT_COUNT[item.fact.section]?.[pages] ?? Infinity);
  // Another wording of a paragraph already taken is left out; the user can still add it by hand.
  const take = (item: Scored) => room(item) && !claimed.some((fact) => sameClaim(fact, item.fact)) && push(item.fact, item);

  // 3. Summary and skills are chosen by the same evidence, never written afresh.
  //    Résumé versions repeat a skill line with small differences: one per label,
  //    and the stronger wording of a line is the one that is kept.
  for (const [section, cap] of Object.entries(FLAT_COUNT)) {
    const labels = new Set<string>();
    scored
      .filter((item) => item.fact.section === section)
      .sort((a, b) => b.total - a.total)
      .forEach((item) => {
        const label = item.fact.text.split(/[：:]/)[0];
        if (item.total > 0 && !labels.has(label) && labels.size < cap[pages] && (labels.add(label), true)) take(item);
      });
  }

  // 4. Cover the requirements. Every (paragraph, requirement) pair is ranked by
  //    how much of the sentence it answers, weighted by the kind of requirement
  //    and discounted when the match is only general product work. Taking the
  //    strongest pairs first means the one experience that answers a job's
  //    core duty gets in before generic must-have matches use up the page.
  const perRequirementCount = new Map<string, number>();
  scored
    .flatMap((item) => [...item.perRequirement.keys()].map((requirementId) => ({ item, requirementId })))
    .map((pair) => ({
      ...pair,
      rank: (pair.item.perRequirement.get(pair.requirementId) ?? 0) * KIND_WEIGHT[kindOf(pair.requirementId)],
    }))
    .sort((a, b) => b.rank - a.rank)
    .forEach(({ item, requirementId }) => {
      if ((perRequirementCount.get(requirementId) ?? 0) >= PER_REQUIREMENT[pages]) return;
      if (take(item)) perRequirementCount.set(requirementId, (perRequirementCount.get(requirementId) ?? 0) + 1);
    });

  // 5. Fill the remaining space by weight. Content first keeps everything the
  //    job description supports, and nothing it does not: a paragraph that
  //    answers no sentence of the JD stays out however much room is left.
  scored
    .filter((item) => !used.has(item.fact.id))
    .sort((a, b) => b.total - a.total)
    .forEach((item) => {
      const wanted = item.total > 0 && (pages !== 0 || item.perRequirement.size > 0);
      if (wanted) take(item);
    });

  // A job with nothing to say for itself still gets its most relevant paragraph,
  // so no experience is listed with a heading and nothing under it.
  for (const section of ['工作经历', '实习经历']) {
    for (const group of groupsOf(section)) {
      if ((perGroup.get(group) ?? 0) > 0) continue;
      const best = scored.filter((item) => item.fact.group === group).sort((a, b) => b.total - a.total)[0];
      if (best) push(best.fact, best, '该段经历的核心描述');
    }
  }

  // 6. A project, paper or award is listed only when one of its paragraphs was chosen.
  for (const section of ITEM_SECTIONS.slice(2)) {
    for (const group of groupsOf(section)) {
      if ((perGroup.get(group) ?? 0) > 0) pushHeading(group);
    }
  }

  return { picks: order(picks, facts, scored, sectionOf), evidence, gaps };
}

const head = (text: string) => normalize(text).slice(0, 14);

/**
 * Two versions of one claim from different résumé files. Besides a sentence
 * with another ending, this is a sentence whose other version keeps most of
 * its wording (measured on real résumés: the same claim repeats at least 42%
 * of either wording, different paragraphs of one job at most 33%), and the
 * same figures told in a sentence that largely repeats itself.
 */
function sameClaim(a: Fact, b: Fact): boolean {
  if (a.group !== b.group) return false;
  const repeated = containment(a.text, b.text);
  // The same claim arrives several times when a master is imported from several
  // files ("面向顺丰小件业务组织经营场景…" with one word changed). Deduplication is
  // about that, not about the page budget: content first keeps distinct
  // paragraphs (see PER_EXPERIENCE / PER_REQUIREMENT) but still prints one copy
  // of each claim. Relaxing these thresholds produced three pages of
  // near-identical bullets in the delivered file.
  if (similarity(a.text, b.text) >= 0.5 || head(a.text) === head(b.text) || repeated >= 0.42) return true;
  const figures = (fact: Fact) => [...fact.numbers].sort().join('|');
  return a.numbers.length > 0 && figures(a) === figures(b) && repeated >= 0.3;
}

/**
 * Résumé order: section by section; experiences by how directly they answer
 * this job, most recent first on a tie; bullets by relevance.
 */
function order(picks: Pick[], facts: Fact[], scored: Scored[], sectionOf: Map<string, string>): Pick[] {
  const recency = new Map<string, number>();
  facts.forEach((fact, index) => {
    if (!recency.has(fact.group)) recency.set(fact.group, index);
  });
  const scoreOf = new Map(scored.map((item) => [item.fact.id, item]));
  const answer = new Map<string, number>();
  for (const pick of picks) {
    const item = scoreOf.get(pick.factId);
    if (!item) continue;
    answer.set(item.fact.group, Math.max(answer.get(item.fact.group) ?? 0, item.total));
  }
  const sectionRank = (group: string) => {
    const rank = SECTION_ORDER.indexOf(sectionOf.get(group) ?? '');
    return rank >= 0 ? rank : SECTION_ORDER.length;
  };
  return picks
    .map((pick, index) => ({ pick, index }))
    .sort((a, b) => {
      const left = facts.find((fact) => fact.id === a.pick.factId);
      const right = facts.find((fact) => fact.id === b.pick.factId);
      const bySection = sectionRank(left?.group ?? '') - sectionRank(right?.group ?? '');
      if (bySection !== 0) return bySection;
      if (left?.group !== right?.group) {
        return (answer.get(right?.group ?? '') ?? 0) - (answer.get(left?.group ?? '') ?? 0) || (recency.get(left?.group ?? '') ?? 0) - (recency.get(right?.group ?? '') ?? 0);
      }
      const kind = (fact?: Fact) => (fact?.kind === 'header' ? 0 : 1);
      if (kind(left) !== kind(right)) return kind(left) - kind(right);
      return (scoreOf.get(b.pick.factId)?.total ?? 0) - (scoreOf.get(a.pick.factId)?.total ?? 0) || a.index - b.index;
    })
    .map((item) => item.pick);
}
