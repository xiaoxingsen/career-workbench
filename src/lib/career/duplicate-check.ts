import { conceptsOf, GENERIC_CONCEPTS } from './lexicon';
import { containment, extractNumbers, similarity } from './text';
import type { Fact, Pick } from './types';

export interface CrossSectionDuplicateWarning {
  workFactId: string;
  workSection: string;
  workGroup: string;
  workText: string;
  projectFactId: string;
  projectSection: string;
  projectGroup: string;
  projectText: string;
  score: number;
  sharedSignals: string[];
}

const WORK_SECTIONS = new Set(['工作经历', '实习经历']);
const PROJECT_SECTIONS = new Set(['项目经历', '科研经历']);

/**
 * Detects highly overlapping bullets picked into both 工作/实习经历 and 项目/科研经历
 * so candidates avoid repeating the same experience twice on a 1-page résumé.
 */
export function detectCrossSectionDuplicates(
  picks: Pick[],
  facts: Fact[],
): CrossSectionDuplicateWarning[] {
  const factById = new Map(facts.map((f) => [f.id, f]));

  interface PickedBullet {
    factId: string;
    section: string;
    group: string;
    text: string;
    concepts: Set<string>;
    numbers: Set<string>;
  }

  const workItems: PickedBullet[] = [];
  const projectItems: PickedBullet[] = [];

  for (const pick of picks) {
    const fact = factById.get(pick.factId);
    if (!fact || fact.archived || fact.kind !== 'bullet') continue;
    const text = (pick.text || fact.text).trim();
    if (text.length < 8) continue;

    const concepts = new Set([...conceptsOf(text)].filter((c) => !GENERIC_CONCEPTS.has(c)));
    const numbers = new Set(extractNumbers(text));
    const entry: PickedBullet = {
      factId: fact.id,
      section: fact.section,
      group: fact.group,
      text,
      concepts,
      numbers,
    };

    if (WORK_SECTIONS.has(fact.section)) {
      workItems.push(entry);
    } else if (PROJECT_SECTIONS.has(fact.section)) {
      projectItems.push(entry);
    }
  }

  if (workItems.length === 0 || projectItems.length === 0) return [];

  const warnings: CrossSectionDuplicateWarning[] = [];
  const seenPairs = new Set<string>();

  for (const w of workItems) {
    for (const p of projectItems) {
      const pairKey = `${w.factId}::${p.factId}`;
      if (seenPairs.has(pairKey)) continue;

      const sim = similarity(w.text, p.text);
      const cont = containment(w.text, p.text);
      const sharedNumbers = [...w.numbers].filter((n) => p.numbers.has(n));
      const sharedConcepts = [...w.concepts].filter((c) => p.concepts.has(c));

      const isDuplicate =
        sim >= 0.45 ||
        cont >= 0.62 ||
        (sim >= 0.28 &&
          ((sharedNumbers.length >= 1 && sharedConcepts.length >= 2) ||
            sharedConcepts.length >= 4));

      if (!isDuplicate) continue;
      seenPairs.add(pairKey);

      const score = Math.min(1, Math.max(sim, cont * 0.9));
      const sharedSignals = [
        ...sharedNumbers.slice(0, 3).map((n) => `指标 ${n}`),
        ...sharedConcepts.slice(0, 4),
      ];

      warnings.push({
        workFactId: w.factId,
        workSection: w.section,
        workGroup: w.group,
        workText: w.text,
        projectFactId: p.factId,
        projectSection: p.section,
        projectGroup: p.group,
        projectText: p.text,
        score,
        sharedSignals,
      });
    }
  }

  warnings.sort((a, b) => b.score - a.score);
  return warnings.slice(0, 5);
}
