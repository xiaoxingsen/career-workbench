import { createHash } from 'node:crypto';
import type { DeliveryState } from './types';

/** Whitespace and punctuation are ignored whenever two strings are compared for identity. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .normalize('NFKC');
}

export function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Stable paragraph id: same section, group and wording always yield the same id. */
export function stableFactId(section: string, group: string, kind: string, text: string): string {
  return createHash('sha1').update(`${section}|${group}|${kind}|${normalize(text)}`).digest('hex').slice(0, 16);
}

function bigrams(text: string): Set<string> {
  const chars = Array.from(normalize(text));
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1]);
  return out;
}

/** Jaccard similarity over character bigrams; 0–1. Good enough to spot near-duplicate wording. */
export function similarity(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const item of left) if (right.has(item)) shared++;
  return shared / (left.size + right.size - shared);
}

/** How much of each of two sentences the other one repeats: the smaller of the two shares, 0–1. */
export function containment(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const item of left) if (right.has(item)) shared++;
  return Math.min(shared / left.size, shared / right.size);
}

const DATE_RANGE =
  /(\d{4})\s*[./年-]\s*(\d{1,2})?\s*[月.]?\s*[-—–~～至到]+\s*(?:(\d{4})\s*[./年-]\s*(\d{1,2})?\s*[月.]?|至今|现在|今|present|now)/i;

export function parseDateRange(text: string): { start: string; end: string; current: boolean } | null {
  const match = DATE_RANGE.exec(text);
  if (!match) return null;
  const fmt = (year: string, month?: string) => (month ? `${year}.${month.padStart(2, '0')}` : year);
  const current = !match[3];
  return {
    start: fmt(match[1], match[2]),
    end: current ? '' : fmt(match[3], match[4]),
    current,
  };
}

/** Most recent month mentioned in a header, as a sortable number (YYYYMM); 0 when none. */
export function recency(text: string): number {
  const range = parseDateRange(text);
  if (range) {
    if (range.current) return 999999;
    const end = range.end || range.start;
    return Number(end.replace('.', ''));
  }
  const loose = /(\d{4})(?:\s*[./年-]\s*(\d{1,2}))?/.exec(text);
  if (!loose) return 0;
  return Number(loose[1] + (loose[2] ? loose[2].padStart(2, '0') : ''));
}

const NUMBER_UNIT =
  /(\d+(?:\.\d+)?)\s*(个百分点|万|亿|元|名|人|家|个|条|项|天|日|月|年|小时|分钟|次|单|票|件|吨|公里|kg|km|倍|分|ms|s|%|％)?/g;

/** Every number with the unit written next to it. Rewrites must not add, drop or change any of them. */
export function extractNumbers(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(NUMBER_UNIT)) {
    const unit = (match[2] || '').replace(/％/, '%');
    out.push(`${match[1]}${unit}`);
  }
  return out;
}

const DELIVERY_RULES: [Delivery, RegExp][] = [
  ['live', /上线|部署|交付|落地|投产|发布|运行中|正式启用|投入运行/],
  ['pilot', /试点|试运行|灰度|内测|试运行|小范围/],
  ['prototype', /原型|demo|演示|样机|试作|mock/i],
  ['plan', /方案|建议书|计划书|规划|设计稿|未实施|待开发/],
  // 强化学习 / 机器学习 are subjects, not evidence of a course.
  ['learning', /课程|培训|(?<![强机深])学习|练习|作业|自学|复现|比赛|竞赛/],
];

type Delivery = 'live' | 'pilot' | 'prototype' | 'plan' | 'learning';

/** Reads the delivery state off the wording. A text with no signal is `unknown`, never assumed live. */
export function detectDelivery(text: string): DeliveryState {
  for (const [state, pattern] of DELIVERY_RULES) {
    if (pattern.test(text)) return state;
  }
  return 'unknown';
}

export const DELIVERY_LABELS: Record<DeliveryState, string> = {
  live: '已上线／已交付',
  pilot: '试点运行',
  prototype: '原型／演示',
  plan: '方案／规划',
  learning: '学习／竞赛',
  unknown: '未写明',
};
