import { asc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerMasterRevisions } from '@/lib/db/schema-career';
import type { Conflict, Fact } from './types';

/**
 * Moving the master résumé between installations.
 *
 * The master résumé is the one thing in this app the user cannot recreate by
 * clicking: it is every paragraph they ever wrote, with the wording they chose
 * where their files disagree, and where each paragraph came from. A reinstall
 * used to mean losing it, so this module reads it out into a versioned file and
 * writes it back — without carrying keys, drafts, finals or interviews.
 *
 * Rules the format keeps:
 *   - every revision in order, so a restored master looks like the one exported;
 *   - fact IDs kept as they are, because conflicts point at them;
 *   - the user's own choice inside each conflict kept (`chosenFactId`);
 *   - nothing bound to this machine: no user id, no API key, no file paths.
 */

export const EXCHANGE_FORMAT = 'career-workbench/master';
/** Bump when the shape changes in a way older readers cannot handle. */
export const EXCHANGE_VERSION = 1;

export interface ExchangeRevision {
  revision: number;
  note: string;
  /** ISO timestamp of the save, so the restored history keeps its dates. */
  createdAt: string;
  facts: Fact[];
  conflicts: Conflict[];
}

export interface MasterExchange {
  format: typeof EXCHANGE_FORMAT;
  version: number;
  exportedAt: string;
  /** What the file covers, and what the user should back up another way. */
  scope: { includes: string[]; excludes: string[] };
  revisions: ExchangeRevision[];
}

export interface RestoreCounts {
  revisions: number;
  facts: number;
  visible: number;
  confirmed: number;
  conflicts: number;
  resolved: number;
  archived: number;
}

/** A request the user can fix, carrying the status the route should answer with. */
export class TransferError extends Error {
  status = 400;
  code: string;
  problems: string[];
  existing?: { revisions: number; facts: number };

  constructor(code: string, message: string, options: { status?: number; problems?: string[]; existing?: RestoreCounts } = {}) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
    this.status = options.status ?? 400;
    this.problems = options.problems ?? [];
    this.existing = options.existing;
  }
}

const FACT_KINDS = new Set(['field', 'header', 'bullet']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Reads the whole history, oldest revision first. */
export async function exportMaster(userId: string): Promise<MasterExchange> {
  await dbReady;
  const rows = await db
    .select()
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(asc(careerMasterRevisions.revision));
  if (rows.length === 0) {
    throw new TransferError('empty', '这台机器上还没有母简历，没有可导出的内容。', { status: 409 });
  }
  return {
    format: EXCHANGE_FORMAT,
    version: EXCHANGE_VERSION,
    exportedAt: new Date().toISOString(),
    scope: {
      includes: ['母简历的全部修订', '每段原文与出处定位', '冲突候选与你已选定的写法', '确认／暂用／归档状态'],
      excludes: ['模型密钥与设置', '岗位与岗位稿', '已定稿的投递件与面试记录'],
    },
    revisions: rows.map((row: { revision: number; note: string; createdAt: Date; facts: unknown; conflicts: unknown }) => ({
      revision: row.revision,
      note: row.note,
      createdAt: new Date(row.createdAt).toISOString(),
      facts: (row.facts as Fact[]) ?? [],
      conflicts: (row.conflicts as Conflict[]) ?? [],
    })),
  };
}

/**
 * Checks a file the user picked before anything is written. Problems are
 * collected (not thrown on the first one) so the message can list them all.
 */
export function readExchange(payload: unknown): MasterExchange {
  const problems: string[] = [];
  const fail = () => {
    const detail = problems.length ? ` ${problems.slice(0, 5).join('；')}${problems.length > 5 ? `（另有 ${problems.length - 5} 处）` : ''}` : '';
    throw new TransferError('invalid', `这个文件不能用来恢复母简历。${detail}`, { problems, status: 400 });
  };
  if (!isRecord(payload)) fail();

  const root = payload as Record<string, unknown>;
  if (root.format !== EXCHANGE_FORMAT) {
    problems.push(`不是母简历备份文件（format 应为 ${EXCHANGE_FORMAT}）`);
  }
  const version = Number(root.version);
  if (!Number.isInteger(version) || version < 1) {
    problems.push('缺少格式版本号');
  } else if (version > EXCHANGE_VERSION) {
    problems.push(`这个备份来自更新的版本（v${version}），当前应用只认到 v${EXCHANGE_VERSION}`);
  }
  const rawRevisions = root.revisions;
  if (!Array.isArray(rawRevisions) || rawRevisions.length === 0) {
    problems.push('文件里没有任何修订');
    fail();
  }

  const seenRevisions = new Set<number>();
  const revisions: ExchangeRevision[] = [];
  for (const [index, raw] of (rawRevisions as unknown[]).entries()) {
    const where = `第 ${index + 1} 个修订`;
    if (!isRecord(raw)) {
      problems.push(`${where}不是对象`);
      continue;
    }
    const revision = Number(raw.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      problems.push(`${where}的修订号无效`);
      continue;
    }
    if (seenRevisions.has(revision)) {
      problems.push(`修订号 ${revision} 出现了两次`);
      continue;
    }
    seenRevisions.add(revision);

    const createdAt = new Date(text(raw.createdAt));
    if (Number.isNaN(createdAt.getTime())) problems.push(`修订 ${revision} 的保存时间无法解析`);

    const rawFacts = Array.isArray(raw.facts) ? raw.facts : null;
    if (!rawFacts) {
      problems.push(`修订 ${revision} 没有段落列表`);
      continue;
    }
    const ids = new Set<string>();
    const facts: Fact[] = [];
    for (const [factIndex, candidate] of rawFacts.entries()) {
      if (!isRecord(candidate)) {
        problems.push(`修订 ${revision} 第 ${factIndex + 1} 段不是对象`);
        continue;
      }
      const id = text(candidate.id);
      if (!id) {
        problems.push(`修订 ${revision} 第 ${factIndex + 1} 段缺少 id`);
        continue;
      }
      if (ids.has(id)) {
        problems.push(`修订 ${revision} 里段落 id ${id} 重复`);
        continue;
      }
      ids.add(id);
      if (!FACT_KINDS.has(text(candidate.kind))) {
        problems.push(`修订 ${revision} 的段落 ${id} 类型无效`);
      }
      if (typeof candidate.text !== 'string') {
        problems.push(`修订 ${revision} 的段落 ${id} 没有原文`);
      }
      facts.push({
        ...(candidate as unknown as Fact),
        id,
        text: text(candidate.text),
        tags: Array.isArray(candidate.tags) ? (candidate.tags as string[]) : [],
        numbers: Array.isArray(candidate.numbers) ? (candidate.numbers as string[]) : [],
        sources: Array.isArray(candidate.sources) ? (candidate.sources as Fact['sources']) : [],
        confirmed: candidate.confirmed === true,
      });
    }

    const rawConflicts = Array.isArray(raw.conflicts) ? raw.conflicts : [];
    const conflicts: Conflict[] = [];
    for (const conflict of rawConflicts) {
      if (!isRecord(conflict)) continue;
      const candidates = Array.isArray(conflict.candidates) ? conflict.candidates : [];
      for (const candidate of candidates) {
        if (!isRecord(candidate)) continue;
        for (const factId of Array.isArray(candidate.factIds) ? candidate.factIds : []) {
          if (!ids.has(text(factId))) {
            problems.push(`修订 ${revision} 的冲突 ${text(conflict.id)} 引用了不存在的段落 ${text(factId)}`);
          }
        }
      }
      const chosen = text(conflict.chosenFactId);
      if (chosen) {
        const referenced = candidates.some((candidate) => isRecord(candidate) && Array.isArray(candidate.factIds) && candidate.factIds.map(text).includes(chosen));
        if (!referenced) problems.push(`修订 ${revision} 的冲突 ${text(conflict.id)} 选定的段落不在候选里`);
      }
      conflicts.push(conflict as unknown as Conflict);
    }

    revisions.push({ revision, note: text(raw.note), createdAt: createdAt.toISOString(), facts, conflicts });
  }

  if (revisions.length === 0) fail();
  if (problems.length > 0) fail();
  revisions.sort((left, right) => left.revision - right.revision);
  return {
    format: EXCHANGE_FORMAT,
    version: EXCHANGE_VERSION,
    exportedAt: new Date(text((payload as Record<string, unknown>).exportedAt) || Date.now()).toISOString(),
    scope: isRecord(root.scope)
      ? {
          includes: Array.isArray(root.scope.includes) ? (root.scope.includes as string[]) : [],
          excludes: Array.isArray(root.scope.excludes) ? (root.scope.excludes as string[]) : [],
        }
      : { includes: [], excludes: [] },
    revisions,
  };
}

export function countFacts(revisions: ExchangeRevision[]): RestoreCounts {
  const latest = revisions[revisions.length - 1];
  const facts = latest?.facts ?? [];
  const visible = facts.filter((fact) => !fact.archived);
  return {
    revisions: revisions.length,
    facts: facts.length,
    visible: visible.length,
    confirmed: visible.filter((fact) => fact.confirmed).length,
    conflicts: latest?.conflicts.length ?? 0,
    resolved: (latest?.conflicts ?? []).filter((conflict) => conflict.chosenFactId).length,
    archived: facts.filter((fact) => fact.archived).length,
  };
}

/**
 * Writes an exported file back. The whole history goes in inside one SQLite
 * transaction, so a file that fails halfway leaves the previous master exactly
 * as it was — and importing the same file twice does not double the facts
 * because the target history is replaced, not appended to.
 */
export async function restoreMaster(userId: string, payload: unknown, options: { replace?: boolean } = {}) {
  await dbReady;
  const exchange = readExchange(payload);
  const existing = await db
    .select({ revision: careerMasterRevisions.revision, facts: careerMasterRevisions.facts })
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(asc(careerMasterRevisions.revision));
  if (existing.length > 0 && options.replace !== true) {
    const latestFacts = (existing[existing.length - 1].facts as Fact[]) ?? [];
    throw new TransferError('non-empty', `这台机器上已有母简历（第 ${existing[existing.length - 1].revision} 次修订，${latestFacts.length} 段）。恢复会替换它。`, {
      status: 409,
      existing: {
        revisions: existing.length,
        facts: latestFacts.length,
        visible: latestFacts.filter((fact) => !fact.archived).length,
        confirmed: latestFacts.filter((fact) => fact.confirmed && !fact.archived).length,
        conflicts: 0,
        resolved: 0,
        archived: latestFacts.filter((fact) => fact.archived).length,
      },
    });
  }

  // better-sqlite3 transactions are synchronous: no awaits inside this callback,
  // or the transaction commits before the inserts run. `db` is typed `any` by the
  // adapter interface, so the handle is described here rather than imported.
  type WriteHandle = { insert: typeof db.insert; delete: typeof db.delete };
  db.transaction((tx: WriteHandle) => {
    if (existing.length > 0) {
      tx.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).run();
    }
    for (const revision of exchange.revisions) {
      tx.insert(careerMasterRevisions)
        .values({
          id: crypto.randomUUID(),
          userId,
          revision: revision.revision,
          facts: revision.facts,
          conflicts: revision.conflicts,
          note: revision.note,
          createdAt: new Date(revision.createdAt),
        })
        .run();
    }
  });

  const counts = countFacts(exchange.revisions);
  return { ...counts, replaced: existing.length > 0 };
}

/** The filename the browser should save an export as. */
export function exchangeFilename(iso = new Date().toISOString()): string {
  const stamp = iso.slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return `母简历备份-${stamp}.json`;
}
