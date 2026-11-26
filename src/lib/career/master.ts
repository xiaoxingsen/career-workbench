import { containment, normalize, similarity, stableFactId } from './text';
import { FLAT_SECTIONS } from './structure';
import { APPROVED_NOTE, EDITED_NOTE, type Conflict, type ConflictCandidate, type Fact, type FactSource } from './types';

/**
 * Merging imported paragraphs into one master résumé, and finding where the
 * materials disagree.
 *
 * The unit of merging is the *experience*: every file words the same job or
 * project under its own heading ("储备网点负责人｜顺丰速运深莞区" in one,
 * "经营管理网点支持专员｜顺丰速运深莞区" in another). Paragraphs are tied to
 * an experience by the organisation on the dated heading, or by the heading
 * itself when it carries no date, so importing a second version of a résumé
 * adds wording to an experience instead of growing a second one.
 *
 * Disagreements are reported, never settled here: titles, dates, contact
 * fields and numbers that differ between sources become conflicts the user
 * resolves in one place.
 */

export interface CanonicalMaster {
  facts: Fact[];
  conflicts: Conflict[];
}

const keyOf = (fact: Fact) => normalize(fact.text);

function sameSource(a: FactSource, b: FactSource): boolean {
  return a.file === b.file && a.location === b.location;
}

function mergeSources(into: FactSource[], from: FactSource[]): FactSource[] {
  const out = [...into];
  for (const source of from) {
    if (!out.some((existing) => sameSource(existing, source))) out.push(source);
  }
  return out;
}

/** Word files keep the author's spacing; PDF extraction inserts spaces around Latin text. Prefer the Word wording. */
function preferText(current: Fact, incoming: Fact): string {
  const score = (fact: Fact) => (fact.sources.some((source) => /\.docx$/i.test(source.file)) ? 0 : 1) + (fact.text.match(/ /g) ?? []).length / 1000;
  return score(incoming) < score(current) ? incoming.text : current.text;
}

const ORG_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司|集团)$/;

/** Organisation names as the user wrote them in different files. */
export function orgKey(org: string): string {
  return normalize(org).replace(ORG_SUFFIX, '');
}

const MIN_FRAGMENT = 8;

/** Consecutive lines of one PDF that, read together, are `text`: a paragraph the reader cut apart. */
function splitPdfLines(facts: Fact[], text: string): Fact[] | null {
  for (let start = 0; start < facts.length; start++) {
    const first = facts[start];
    const cut = first.sources.length > 0 && first.sources.every((source) => /\.pdf$/i.test(source.file)) && !/[。；;！？!?]$/.test(first.text);
    if (first.archived || !cut) continue;
    const pieces = [first];
    let joined = keyOf(first);
    while (joined.length < text.length && pieces.length < 3) {
      const next = facts[start + pieces.length];
      const sameLine = next && !next.archived && next.kind === first.kind && fileOf(next) === fileOf(first) && next.block === first.block;
      if (!sameLine) break;
      pieces.push(next);
      joined += keyOf(next);
    }
    if (pieces.length > 1 && joined === text) return pieces;
  }
  return null;
}

/**
 * Adds imported paragraphs to the master. Equal wording (ignoring spacing and
 * punctuation) merges sources; a fragment of a longer paragraph — a wrapped
 * line from a PDF — merges into the paragraph it belongs to.
 */
export function mergeFacts(existing: Fact[], incoming: Fact[]): Fact[] {
  const facts: Fact[] = existing.map((fact) => ({ ...fact, sources: [...fact.sources], tags: [...fact.tags], numbers: [...fact.numbers] }));
  // Keyed by wording alone, not by section: one file prints an internship under
  // 工作经历 and another under 实习经历, and it is still the same paragraph.
  const byKey = new Map<string, number>();
  facts.forEach((fact, index) => {
    if (!fact.archived) byKey.set(keyOf(fact), index);
  });

  for (const raw of incoming) {
    const key = keyOf(raw);
    const fromPdf = raw.sources.every((source) => /\.pdf$/i.test(source.file));
    // A wrapped line the PDF reader could not rejoin is a stray fragment, not a
    // paragraph of its own: short, cut mid-sentence, found nowhere else.
    if (fromPdf && !/[。；;！？!?]$/.test(raw.text) && key.length < 14) continue;
    const exact = byKey.get(key);
    if (exact !== undefined) {
      const fact = facts[exact];
      fact.sources = mergeSources(fact.sources, raw.sources);
      fact.text = preferText(fact, raw);
      continue;
    }
    const fragment = keyOf(raw);
    // Only a PDF line may be a fragment of a longer paragraph. A Word heading
    // that reads like the start of another heading is its own paragraph.
    if (fromPdf && fragment.length >= MIN_FRAGMENT) {
      const holder = facts.findIndex((fact) => !fact.archived && keyOf(fact).length > fragment.length && keyOf(fact).includes(fragment));
      if (holder >= 0) {
        facts[holder].sources = mergeSources(facts[holder].sources, raw.sources);
        continue;
      }
    }
    // The PDF reader may also cut one paragraph into consecutive lines that
    // no file prints apart. When this paragraph reads as those lines joined,
    // it is that paragraph: its wording and source go to the first line and
    // the others cease to exist.
    if (fragment.length >= MIN_FRAGMENT) {
      const joined = splitPdfLines(facts, fragment);
      if (joined) {
        const [first, ...rest] = joined;
        // The wording is chosen before the sources are joined: afterwards both read as Word.
        const text = preferText(first, raw);
        first.text = text;
        first.sources = mergeSources(first.sources, raw.sources);
        for (const piece of rest) facts.splice(facts.indexOf(piece), 1);
        facts.forEach((fact, index) => {
          if (!fact.archived) byKey.set(keyOf(fact), index);
        });
        continue;
      }
    }
    byKey.set(key, facts.length);
    facts.push({ ...raw, id: raw.id || stableFactId(raw.section, '', raw.kind, raw.text), sources: [...raw.sources] });
  }
  return facts;
}

interface Experience {
  titles: Fact[];
  blocks: Set<string>;
}

const isTitleHeader = (fact: Fact) =>
  fact.kind === 'header' && (Boolean(fact.entry?.org) || normalize(fact.text) === normalize(fact.block));

const fileOf = (fact: Fact) => fact.sources[0]?.file ?? '';
/** One heading in one file. */
const blockOf = (fact: Fact) => `${fileOf(fact)}\u0000${normalize(fact.block)}`;

const SECTION_ORDER = [
  '基本信息', '求职意向', '个人简介', '专业技能', '工作经历', '实习经历',
  '项目经历', '科研经历', '荣誉奖项', '教育背景', '证书', '补充说明',
];

function groupRecency(facts: Fact[]): Map<string, number> {
  const recency = new Map<string, number>();
  for (const fact of facts) {
    if (fact.kind !== 'header' || !fact.entry) continue;
    const value = fact.entry.current ? 999999 : Number((fact.entry.end || fact.entry.start).replace('.', ''));
    recency.set(fact.group, Math.max(recency.get(fact.group) ?? 0, value));
  }
  return recency;
}

/** Section in résumé order, then most recent experience first; otherwise keeps the order paragraphs came in. */
export function orderFacts(facts: Fact[]): Fact[] {
  const recency = groupRecency(facts);
  const sectionRank = (name: string) => {
    const rank = SECTION_ORDER.indexOf(name);
    return rank >= 0 ? rank : SECTION_ORDER.length;
  };
  return facts
    .map((fact, index) => ({ fact, index }))
    .sort((a, b) => {
      const bySection = sectionRank(a.fact.section) - sectionRank(b.fact.section);
      if (bySection !== 0) return bySection;
      if (a.fact.group !== b.fact.group) {
        return (recency.get(b.fact.group) ?? 0) - (recency.get(a.fact.group) ?? 0);
      }
      return a.index - b.index;
    })
    .map((item) => item.fact);
}

/**
 * A wording counts as the user's decision only when they settled it there
 * (see APPROVED_NOTE / EDITED_NOTE). A figure or a title adopted silently
 * from an earlier file is not a decision about a different one that turns
 * up in a later file: that stays open.
 */
const approved = (...facts: Fact[]) => facts.find((fact) => fact.confirmed && (fact.note === APPROVED_NOTE || fact.note === EDITED_NOTE));

/**
 * Assigns every paragraph to one experience, names each experience after its
 * (confirmed, else provisional, else first) heading, and reports conflicts.
 */
export function canonicalize(input: Fact[]): CanonicalMaster {
  const facts = input.map((fact) => ({ ...fact }));

  // 1. The heading paragraph of every block, in the order the paragraphs came in.
  //    A heading printed alike in two files is one paragraph with two sources,
  //    but it still opens a block in each file: the paragraphs under it in the
  //    second file belong to that experience too.
  const blockTitles = new Map<string, Fact[]>();
  for (const fact of facts) {
    if (fact.section === '基本信息' || FLAT_SECTIONS.has(fact.section) || !isTitleHeader(fact)) continue;
    for (const file of new Set(fact.sources.map((source) => source.file))) {
      const block = `${file}\u0000${normalize(fact.block)}`;
      blockTitles.set(block, [...(blockTitles.get(block) ?? []), fact]);
    }
  }

  // 2. Blocks that name the same organisation are the same experience. Files
  //    abbreviate ("顺丰速运" / "顺丰速运深莞区"), so a name that starts with
  //    another means the same organisation; the longest name stands for it.
  const blockExperience = new Map<string, string>();
  const experiences = new Map<string, Experience>();
  const datedOrgs = new Map<string, string>();
  for (const [block, titles] of blockTitles) {
    const dated = titles.find((title) => title.entry?.org);
    if (dated?.entry?.org) datedOrgs.set(block, orgKey(dated.entry.org));
  }
  const allOrgs = [...new Set(datedOrgs.values())];
  const fullOrgName = (name: string) =>
    allOrgs.reduce(
      (longest, other) => (other.length >= 2 && other.startsWith(name) && other.length > longest.length ? other : longest),
      name,
    );
  // A project or a paper has no organisation: files name it by its title,
  // spelled out a little differently in each ("…关键技术研究" / "…研究").
  // The same period and largely the same words make it one experience; its
  // titles are then reported below as wordings the user chooses between.
  const titledKey = new Map<string, string>();
  const titled: { key: string; title: Fact }[] = [];
  for (const [block, titles] of blockTitles) {
    const title = titles[0];
    const dated = titles.find((item) => item.entry?.org);
    let key = `t:${normalize(title.text)}`;
    const period = title.entry;
    if (!dated && period?.start && period.end && !period.current) {
      const same = titled.find(
        (item) =>
          item.title.section === title.section &&
          item.title.entry?.start === period.start &&
          item.title.entry.end === period.end &&
          containment(normalize(item.title.text).replace(/\d/g, ''), normalize(title.text).replace(/\d/g, '')) >= 0.75,
      );
      if (same) key = same.key;
    }
    titledKey.set(block, key);
    titled.push({ key, title });
  }
  for (const [block, titles] of blockTitles) {
    const dated = titles.find((title) => title.entry?.org);
    // A heading with no date still belongs to an experience whose organisation
    // it names ("网点支持专员顺丰速运" under 顺丰速运深莞区).
    const namedOrg = dated?.entry?.org
      ? datedOrgs.get(block)!
      : allOrgs.find((org) => normalize(titles[0].text).includes(org));
    // Studying and working at the same university are two experiences.
    const school = titles[0].section === '教育背景' ? 'edu' : 'org';
    const key = namedOrg !== undefined ? `o:${school}:${fullOrgName(namedOrg)}` : titledKey.get(block)!;
    blockExperience.set(block, key);
    const experience = experiences.get(key) ?? { titles: [], blocks: new Set<string>() };
    // With a dated heading in the block, only dated headings name the experience;
    // an undated one is a subtitle of the block it was printed in.
    const naming = titles.filter((title) => (dated ? Boolean(title.entry?.org) : true));
    for (const title of naming) {
      if (!experience.titles.includes(title)) experience.titles.push(title);
    }
    experience.blocks.add(block);
    experiences.set(key, experience);
  }

  // 3. Name, section and membership of each experience, and where sources disagree.
  const conflicts: Conflict[] = [];
  for (const [key, experience] of experiences) {
    const titles = experience.titles;
    const chosen = titles.find((title) => approved(title));
    const provisional = titles.find((title) => title.provisional);
    const name = (chosen ?? provisional ?? titles[0])?.text ?? '';
    const members = facts.filter((fact) => blockExperience.get(blockOf(fact)) === key);
    const sectionVotes = new Map<string, number>();
    for (const fact of members) sectionVotes.set(fact.section, (sectionVotes.get(fact.section) ?? 0) + 1);
    const section = [...sectionVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    for (const fact of members) {
      fact.group = name || fact.block;
      if (section) fact.section = section;
    }

    if (titles.length > 1) {
      // For a degree the printed "title" is laid out differently in every
      // template, so only its dates can disagree.
      const comparesTitle = section !== '教育背景';
      const byWording = new Map<string, Fact[]>();
      for (const title of titles) {
        const meta = title.entry;
        const signature = [comparesTitle ? titleKey(title) : '', meta?.start ?? '', meta?.end ?? '', meta?.current ?? ''].join('|');
        byWording.set(signature, [...(byWording.get(signature) ?? []), title]);
      }
      const wordings = [...byWording.values()];
      if (wordings.length > 1) {
        const titlesDiffer = comparesTitle && new Set(titles.map(titleKey)).size > 1;
        conflicts.push({
          id: `c:${key}:${titlesDiffer ? 'title' : 'date'}`,
          type: titlesDiffer ? 'title' : 'date',
          subject: titles[0].entry?.org || name,
          candidates: wordings.map((wording) => ({
            factIds: wording.map((title) => title.id),
            text: wording[0].text,
            sources: wording.flatMap((title) => title.sources),
          })),
          ...(chosen ? { chosenFactId: chosen.id } : {}),
        });
      }
    }

    // Same claim, different numbers: the user has to say which wording is right.
    const bullets = members.filter((fact) => fact.kind === 'bullet' && !fact.archived);
    const disputedNumbers = new Set<string>();
    for (let left = 0; left < bullets.length; left++) {
      for (let right = left + 1; right < bullets.length; right++) {
        const a = bullets[left];
        const b = bullets[right];
        // Three wordings of one claim make one conflict, not three.
        if (disputedNumbers.has(a.id) || disputedNumbers.has(b.id)) continue;
        if (normalize(a.text) === normalize(b.text) || similarity(a.text, b.text) < 0.5) continue;
        if ([...a.numbers].sort().join('|') === [...b.numbers].sort().join('|')) continue;
        disputedNumbers.add(a.id);
        disputedNumbers.add(b.id);
        conflicts.push({
          id: `c:metric:${[a.id, b.id].sort().join(':')}`,
          type: 'metric',
          subject: name || a.group,
          candidates: [
            { factIds: [a.id], text: a.text, sources: a.sources },
            { factIds: [b.id], text: b.text, sources: b.sources },
          ],
          ...(a.confirmed !== b.confirmed && approved(a, b) ? { chosenFactId: approved(a, b)?.id } : {}),
        });
      }
    }
  }

  // 4. Contact details and other labelled fields that differ between files.
  const openGroups = (fact: Fact) =>
    fact.section === '基本信息' && !fact.archived && !['年龄', '其他', '基本信息', '求职意向', '姓名'].includes(fact.group);
  const fields = facts.filter(openGroups);
  for (const [index, first] of fields.entries()) {
    for (const other of fields.slice(index + 1)) {
      if (other.group !== first.group || normalize(first.text) === normalize(other.text)) continue;
      conflicts.push({
        id: `c:field:${first.group}:${[first.id, other.id].sort().join(':')}`,
        type: 'field',
        subject: first.group,
        candidates: [
          { factIds: [first.id], text: first.text, sources: first.sources },
          { factIds: [other.id], text: other.text, sources: other.sources },
        ],
        ...(first.confirmed !== other.confirmed && approved(first, other) ? { chosenFactId: approved(first, other)?.id } : {}),
      });
    }
  }

  return { facts: orderFacts(facts), conflicts };
}

/** A title as a job, ignoring bracketed notes and spacing: 售前工程师（实习） = 售前工程师. */
function titleKey(title: Fact): string {
  return normalize((title.entry?.title || title.text).replace(/[（(][^）)]*[）)]/g, ''));
}

/** Paragraphs an automatic draft may quote. */
export function eligibleFacts(facts: Fact[], allowProvisional = false): Fact[] {
  return facts.filter(
    (fact) => !fact.archived && (fact.confirmed || (allowProvisional && Boolean(fact.provisional))),
  );
}

export interface Adoption {
  confirmed: number;
  provisional: number;
  skipped: number;
}

/**
 * While a conflict is open neither wording is confirmed, so a draft cannot
 * prefer one for no better reason than that it was imported first. Only the
 * user's own decision there (APPROVED_NOTE / EDITED_NOTE) keeps it confirmed.
 * Returns how many paragraphs were reopened.
 */
export function reopenDisputed(facts: Fact[], conflicts: Conflict[]): number {
  let reopened = 0;
  for (const conflict of conflicts) {
    if (conflict.chosenFactId) continue;
    for (const fact of facts) {
      if (!fact.confirmed || approved(fact)) continue;
      if (!conflict.candidates.some((candidate) => candidate.factIds.includes(fact.id))) continue;
      fact.confirmed = false;
      if (fact.note === '既有简历原文') fact.note = '';
      reopened++;
    }
  }
  return reopened;
}

/**
 * Confirms paragraphs that are plain wording from the user's own résumé files.
 * Anything a conflict touches is left alone: a disputed title, date, number or
 * contact field stays unconfirmed until the user says which wording is right.
 * With `provisionalLatest`, the last-imported wording of a disputed title or
 * date is marked provisional so a draft can be previewed before that review.
 */
export function adoptBaseline(facts: Fact[], conflicts: Conflict[], provisionalLatest = false, includePasted = false): Adoption {
  reopenDisputed(facts, conflicts);
  const disputed = new Set(conflicts.flatMap((conflict) => conflict.candidates.flatMap((candidate) => candidate.factIds)));
  const adoption: Adoption = { confirmed: 0, provisional: 0, skipped: 0 };
  for (const fact of facts) {
    if (fact.archived || fact.confirmed || !fact.sources.length) continue;
    // Text the user typed is theirs, not "wording found in an old file": it is
    // adopted only when the user said so for this import.
    if (!includePasted && fact.sources[0].file === '手工粘贴') continue;
    if (disputed.has(fact.id)) {
      adoption.skipped++;
      continue;
    }
    fact.confirmed = true;
    fact.note = '既有简历原文';
    adoption.confirmed++;
  }
  if (!provisionalLatest) return adoption;
  // Titles, dates and contact fields take the wording from the most recently
  // modified file. Numbers never do: which figure is right is the user's call.
  const recency = (candidate: ConflictCandidate) =>
    Math.max(...candidate.sources.map((source) => Date.parse(source.modifiedAt ?? '') || 0));
  for (const conflict of conflicts) {
    if (conflict.type === 'metric') continue;
    const newest = [...conflict.candidates].sort((a, b) => recency(b) - recency(a))[0];
    if (!newest) continue;
    for (const fact of facts) {
      if (!newest.factIds.includes(fact.id)) continue;
      fact.provisional = true;
      fact.note = '暂按最近导入的文件采用，待你核准';
      adoption.provisional++;
    }
  }
  return adoption;
}
