import { describe, expect, it } from 'vitest';
import type { Conflict, Fact } from './types';
import { EXCHANGE_FORMAT, EXCHANGE_VERSION, countFacts, exchangeFilename, readExchange, TransferError } from './transfer';

/**
 * The master exchange file is what stands between a reinstall and losing years
 * of material, so the reader is tested against the ways a file goes wrong:
 * another app's JSON, a file from a newer build, duplicated revisions or fact
 * IDs, and conflicts pointing at paragraphs that are not in the file.
 */

const fact = (id: string, overrides: Partial<Fact> = {}): Fact => ({
  id,
  section: '工作经历',
  group: '顺丰速运 | 产品经理',
  block: '顺丰速运 | 产品经理',
  kind: 'bullet',
  text: `${id} 的原文`,
  tags: [],
  confirmed: true,
  delivery: 'live',
  numbers: [],
  sources: [{ file: '肖凯产品经理.docx', location: '第 12 段' }],
  ...overrides,
});

const conflict = (overrides: Partial<Conflict> = {}): Conflict => ({
  id: 'conflict-1',
  type: 'title',
  subject: '顺丰速运深莞区',
  candidates: [{ factIds: ['a'], text: '储备网点负责人', sources: [{ file: 'a.docx', location: '第 1 段' }] }],
  ...overrides,
});

const exchange = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: EXCHANGE_FORMAT,
  version: EXCHANGE_VERSION,
  exportedAt: '2026-11-26T10:00:00.000Z',
  scope: { includes: ['母简历的全部修订'], excludes: ['模型密钥与设置'] },
  revisions: [
    {
      revision: 1,
      note: '初始版本',
      createdAt: '2026-11-20T02:00:00.000Z',
      facts: [fact('a'), fact('b', { confirmed: false })],
      conflicts: [conflict()],
    },
    {
      revision: 2,
      note: '导入 肖凯产品经理.docx',
      createdAt: '2026-11-21T03:00:00.000Z',
      facts: [fact('a'), fact('b', { confirmed: true }), fact('c', { kind: 'field', section: '基本信息', archived: true })],
      conflicts: [conflict({ chosenFactId: 'a' })],
    },
  ],
  ...overrides,
});

describe('readExchange', () => {
  it('reads a well-formed backup and keeps revisions in order', () => {
    const parsed = readExchange(exchange());
    expect(parsed.revisions.map((revision) => revision.revision)).toEqual([1, 2]);
    expect(parsed.revisions[1].facts).toHaveLength(3);
    expect(parsed.revisions[1].conflicts[0].chosenFactId).toBe('a');
  });

  it('sorts out-of-order revisions instead of trusting the file', () => {
    const raw = exchange();
    raw.revisions = [...(raw.revisions as unknown[])].reverse();
    expect(readExchange(raw).revisions.map((revision) => revision.revision)).toEqual([1, 2]);
  });

  it('refuses a JSON file that is not a master backup', () => {
    expect(() => readExchange({ hello: 'world' })).toThrow(TransferError);
    try {
      readExchange({ hello: 'world' });
    } catch (error) {
      const typed = error as TransferError;
      expect(typed.code).toBe('invalid');
      expect(typed.problems.join(' ')).toContain(EXCHANGE_FORMAT);
    }
  });

  it('refuses a backup from a newer format version', () => {
    try {
      readExchange(exchange({ version: EXCHANGE_VERSION + 1 }));
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as TransferError).problems.join(' ')).toContain(String(EXCHANGE_VERSION + 1));
    }
  });

  it('refuses a file with no revisions', () => {
    expect(() => readExchange(exchange({ revisions: [] }))).toThrow(/没有任何修订/);
  });

  it('reports a duplicated revision number', () => {
    const raw = exchange();
    const [first] = raw.revisions as Array<Record<string, unknown>>;
    (raw.revisions as unknown[]).push({ ...first });
    try {
      readExchange(raw);
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as TransferError).problems.join(' ')).toContain('出现了两次');
    }
  });

  it('reports a duplicated fact id inside one revision', () => {
    const raw = exchange();
    const second = (raw.revisions as Array<Record<string, unknown>>)[1];
    second.facts = [fact('a'), fact('a', { text: '另一句' })];
    try {
      readExchange(raw);
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as TransferError).problems.join(' ')).toContain('重复');
    }
  });

  it('reports a conflict that points at a paragraph missing from the file', () => {
    const raw = exchange();
    const second = (raw.revisions as Array<Record<string, unknown>>)[1];
    second.conflicts = [conflict({ id: 'conflict-9', candidates: [{ factIds: ['gone'], text: 'x', sources: [] }] })];
    try {
      readExchange(raw);
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as TransferError).problems.join(' ')).toContain('gone');
    }
  });

  it('reports a chosen wording that is not among the candidates', () => {
    const raw = exchange();
    const second = (raw.revisions as Array<Record<string, unknown>>)[1];
    second.conflicts = [conflict({ chosenFactId: 'b' })];
    try {
      readExchange(raw);
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as TransferError).problems.join(' ')).toContain('不在候选里');
    }
  });

  it('accepts a conflict with no choice yet, because open conflicts are normal', () => {
    const parsed = readExchange(exchange());
    expect(parsed.revisions[0].conflicts[0].chosenFactId).toBeUndefined();
  });
});

describe('countFacts', () => {
  it('counts the last revision, the one that becomes the visible master', () => {
    const counts = countFacts(readExchange(exchange()).revisions);
    expect(counts).toMatchObject({ revisions: 2, facts: 3, visible: 2, confirmed: 2, conflicts: 1, resolved: 1, archived: 1 });
  });
});

describe('exchangeFilename', () => {
  it('names the file after the moment it was exported, in a form Windows accepts', () => {
    const name = exchangeFilename('2026-11-26T19:47:22.000Z');
    expect(name).toBe('母简历备份-20261126-1947.json');
    expect(name).not.toMatch(/[:*?"<>|]/);
  });
});
