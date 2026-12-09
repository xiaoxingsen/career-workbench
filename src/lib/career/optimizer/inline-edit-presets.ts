import type { InlineEditActionDefinition, LockedResumeItem } from '../types';

export const BUILTIN_INLINE_EDIT_ACTIONS: InlineEditActionDefinition[] = [
  {
    id: 'concise',
    label: '精简',
    icon: '✂️',
    description: '删除冗余铺垫与重复修饰，控制在 1~2 行高信息密度表达。',
    instruction:
      '在不丢失任何关键动作、系统名称和真实数字的前提下，大幅精简废话与修饰词，控制在 38~65 个汉字内（保留「小标题：正文」格式）。',
    builtin: true,
  },
  {
    id: 'ownership',
    label: '突出个人贡献',
    icon: '🎯',
    description: '把「参与/协助/负责运营」转化为清晰的个人主导、规则定义与架构动作。',
    instruction:
      '明确区分个人与团队边界，把模糊表述强化为个人具体的分析、抽象、建模、规则定义或推进落地的真实动作；绝对禁止把“参与”虚构为不存在的项目总负责人。',
    builtin: true,
  },
  {
    id: 'result_first',
    label: '改成结果前置',
    icon: '📈',
    description: '把业务结果或关键交付物放在冒号后第一短句，再补动作抓手。',
    instruction:
      '采用「小标题：关键结果/可验证交付 + 实现路径」的结果前置句式；若原句无量化结果，可将可验证的产物状态（如上线标准机制、消除了哪类手工错漏）前置，严禁编造假百分比。',
    builtin: true,
  },
  {
    id: 'de_ai',
    label: '去 AI 味',
    icon: '🧹',
    description: '消除“赋能/抓手/闭环/显著提升”等 AI 八股套话，还原一线实干口吻。',
    instruction:
      '彻底去掉“深度赋能、全链路闭环、抓手、显著提升、有效促进”等空洞套话，改用具体的业务动作、对象名与产品/系统构件名称。',
    builtin: true,
  },
  {
    id: 'quantify',
    label: '核实与补充口径',
    icon: '🔢',
    description: '明晰分母、周期、对象数量与对照基线，突出已有实证数字。',
    instruction:
      '优先从已有参考证据或原句中提炼并明确业务口径（如适用对象范围、单/多渠道、日切周期等）；若仍缺失核心对比基线，保持诚实陈述并用风险提示告知用户可补充哪项数据。',
    builtin: true,
  },
];

export function listAllInlineEditActions(
  customActions?: InlineEditActionDefinition[],
): InlineEditActionDefinition[] {
  const custom = Array.isArray(customActions)
    ? customActions.map((a) => ({ ...a, builtin: false }))
    : [];
  return [...BUILTIN_INLINE_EDIT_ACTIONS, ...custom];
}

export function resolveInlineEditAction(
  actionId: string,
  customActions?: InlineEditActionDefinition[],
): InlineEditActionDefinition {
  const all = listAllInlineEditActions(customActions);
  return all.find((a) => a.id === actionId) ?? BUILTIN_INLINE_EDIT_ACTIONS[0];
}

export function buildLockedItemKey(params: {
  sectionType: LockedResumeItem['sectionType'];
  anchorId?: string;
  groupLabel?: string;
  bulletIndex?: number;
}): string {
  const scope = (params.anchorId || params.groupLabel || params.sectionType).trim().slice(0, 64);
  if (params.sectionType === 'summary') return 'summary';
  return `${params.sectionType}:${scope}:${params.bulletIndex ?? 'all'}`;
}

export interface DiffSegment {
  type: 'same' | 'del' | 'add';
  text: string;
}

/**
 * Lightweight character/token LCS diff for crisp inline Before/After display in Chinese & English.
 */
export function computeTextDiffSegments(beforeRaw: string, afterRaw: string): DiffSegment[] {
  const before = beforeRaw.trim();
  const after = afterRaw.trim();
  if (!before && !after) return [];
  if (before === after) return [{ type: 'same', text: after }];
  if (!before) return [{ type: 'add', text: after }];
  if (!after) return [{ type: 'del', text: before }];

  const tokenize = (s: string) =>
    s.match(/[A-Za-z0-9.%+-]+|[\u4e00-\u9fff]|[^\sA-Za-z0-9\u4e00-\u9fff]+|\s+/g) ?? [s];

  const a = tokenize(before);
  const b = tokenize(after);
  // Fall back to whole-string diff for extraordinarily long texts to keep O(N*M) tiny
  if (a.length * b.length > 22000) {
    return [
      { type: 'del', text: before },
      { type: 'add', text: after },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffSegment[] = [];
  const pushSeg = (type: DiffSegment['type'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.type === type) {
      last.text += text;
    } else {
      out.push({ type, text });
    }
  };

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pushSeg('same', a[i]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushSeg('del', a[i]);
      i += 1;
    } else {
      pushSeg('add', b[j]);
      j += 1;
    }
  }
  while (i < m) {
    pushSeg('del', a[i]);
    i += 1;
  }
  while (j < n) {
    pushSeg('add', b[j]);
    j += 1;
  }
  return out;
}
