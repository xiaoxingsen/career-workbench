import { generateText, type LanguageModel } from 'ai';
import { DE_AI_WRITING_RULES, inspectRewriteRisks } from './model';
import {
  BUILTIN_SECTION_SCHEMAS,
  composeExperienceHeader,
  getSectionSchema,
  type FormatSectionResult,
  type FormattedSectionDraftItem,
  type SectionManualFieldsConfig,
  type SectionMode,
  type SectionSchema,
} from './section-schema-meta';
import { canonicalSection, linesFromText, structureLines } from './structure';
import { squash } from './text';
import type { ProposalRiskFlag } from './types';

export {
  BUILTIN_SECTION_SCHEMAS,
  composeExperienceHeader,
  getSectionSchema,
  type FormatSectionResult,
  type FormattedSectionDraftItem,
  type SectionManualFieldsConfig,
  type SectionMode,
  type SectionSchema,
};

const KNOWN_FIELD_ALIASES: Record<string, string> = {
  姓名: '姓名',
  名字: '姓名',
  求职意向: '求职意向',
  意向岗位: '求职意向',
  期望职位: '求职意向',
  电话: '电话',
  手机: '电话',
  联系电话: '电话',
  邮箱: '邮箱',
  电子邮件: '邮箱',
  邮件: '邮箱',
  微信: '微信',
  微信号: '微信',
  住址: '住址',
  现居: '住址',
  城市: '住址',
  所在城市: '住址',
  所在地: '住址',
  工作年限: '工作年限',
  工作经验: '工作年限',
  学历: '学历',
  最高学历: '学历',
  github: 'GitHub',
  linkedin: 'LinkedIn',
  个人网站: '个人网站',
  主页: '个人网站',
  博客: '个人网站',
  年龄: '年龄',
  性别: '性别',
  政治面貌: '政治面貌',
  籍贯: '籍贯',
};

function guessFieldLabel(token: string): string {
  const clean = token.trim();
  if (/^1\d{10}$/.test(clean.replace(/[-\s]/g, ''))) return '电话';
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) return '邮箱';
  if (/github\.com/i.test(clean)) return 'GitHub';
  if (/linkedin\.com/i.test(clean)) return 'LinkedIn';
  if (/^https?:\/\//i.test(clean)) return '个人网站';
  if (/\d+\s*年/.test(clean)) return '工作年限';
  if (/^(?:本科|硕士|博士|大专|MBA)/.test(clean)) return '学历';
  if (/^\d{1,2}\s*岁$/.test(clean)) return '年龄';
  return '其他';
}

const SPACE_FIELD_PATTERN = new RegExp(
  `^(${Object.keys(KNOWN_FIELD_ALIASES).sort((a, b) => b.length - a.length).join('|')})\\s+(.+)$`,
  'i',
);

function parseLocalFieldItems(rawText: string): FormattedSectionDraftItem[] {
  const tokens = rawText
    .split(/[\r\n|｜，,；;]+/)
    .map((s) => squash(s))
    .filter(Boolean);

  const items: FormattedSectionDraftItem[] = [];
  for (const token of tokens) {
    const colonMatch = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(token);
    if (colonMatch) {
      const rawLabel = colonMatch[1].trim();
      const canonicalLabel =
        KNOWN_FIELD_ALIASES[rawLabel.toLowerCase()] ?? KNOWN_FIELD_ALIASES[rawLabel] ?? rawLabel;
      const val = colonMatch[2].trim();
      if (val) {
        items.push({
          section: '基本信息',
          group: canonicalLabel,
          kind: 'field',
          text: `${canonicalLabel}：${val}`,
        });
      }
      continue;
    }
    const spaceMatch = SPACE_FIELD_PATTERN.exec(token);
    if (spaceMatch) {
      const rawLabel = spaceMatch[1].trim();
      const canonicalLabel =
        KNOWN_FIELD_ALIASES[rawLabel.toLowerCase()] ?? KNOWN_FIELD_ALIASES[rawLabel] ?? rawLabel;
      const val = spaceMatch[2].trim();
      if (val) {
        items.push({
          section: '基本信息',
          group: canonicalLabel,
          kind: 'field',
          text: `${canonicalLabel}：${val}`,
        });
        continue;
      }
    }
    const label = guessFieldLabel(token);
    items.push({
      section: '基本信息',
      group: label,
      kind: 'field',
      text: label === '其他' ? token : `${label}：${token}`,
    });
  }
  return items;
}

export function formatSectionLocally(section: string, rawText: string): FormatSectionResult {
  const canonical = canonicalSection(section) || section;
  const schema = getSectionSchema(canonical);
  const clean = rawText.trim();
  const warnings: string[] = [];

  if (!clean) {
    return {
      section: canonical,
      mode: schema.mode,
      items: [],
      warnings: ['请输入内容后再转换'],
      risks: [],
      usedModel: false,
    };
  }

  if (schema.mode === 'field') {
    const items = parseLocalFieldItems(clean);
    return { section: canonical, mode: 'field', items, warnings, risks: [], usedModel: false };
  }

  if (schema.mode === 'flat') {
    const lines = clean
      .split(/\r?\n/)
      .map((l) => squash(l.replace(/^\s*(?:[-•*·▪●◆+]|\d{1,2}[.)、])\s*/, '')))
      .filter(Boolean);
    const items: FormattedSectionDraftItem[] = lines.map((line) => ({
      section: canonical,
      group: canonical,
      kind: 'bullet',
      text: line,
    }));
    return { section: canonical, mode: 'flat', items, warnings, risks: [], usedModel: false };
  }

  const synthetic = `# ${canonical}\n${clean}`;
  const structured = structureLines(linesFromText(synthetic, '手工输入'), '手工输入');
  const items: FormattedSectionDraftItem[] = [];
  let currentGroup = '';

  for (const fact of structured.facts) {
    if (fact.section !== canonical) continue;
    if (fact.kind === 'header') {
      currentGroup = fact.text;
      items.push({
        section: canonical,
        group: fact.text,
        kind: 'header',
        text: fact.text,
      });
    } else {
      const grp = currentGroup || fact.group || canonical;
      items.push({
        section: canonical,
        group: grp,
        kind: 'bullet',
        text: fact.text,
      });
    }
  }

  if (!items.some((i) => i.kind === 'header') && items.length > 0) {
    warnings.push(
      `未在原文中识别到明确的「${canonical}」经历标题行，保存前请在上方补全标题（如「职位｜单位　YYYY.MM—YYYY.MM」）。`,
    );
  }

  return {
    section: canonical,
    mode: 'experience',
    items,
    warnings: [...warnings, ...structured.warnings],
    risks: [],
    usedModel: false,
  };
}

export async function formatSectionWithAI(
  model: LanguageModel,
  params: { section: string; rawText: string; customHint?: string },
): Promise<FormatSectionResult> {
  const canonical = canonicalSection(params.section) || params.section;
  const schema = getSectionSchema(canonical);
  const rawText = params.rawText.trim();

  if (!rawText) {
    return {
      section: canonical,
      mode: schema.mode,
      items: [],
      warnings: ['请输入内容后再转换'],
      risks: [],
      usedModel: false,
    };
  }

  let jsonSpec = '';
  if (schema.mode === 'field') {
    jsonSpec = '{"items":[{"label":"字段名","value":"字段值"}],"warnings":["可选缺失提醒"]}';
  } else if (schema.mode === 'experience') {
    jsonSpec =
      '{"header":"规范标题行（找不到时间/单位也只用原文信息，禁止编造）","bullets":["小标题：动作与结果"],"warnings":["可选缺失提醒"]}';
  } else {
    jsonSpec = '{"items":["规范条目1","规范条目2"],"warnings":["可选缺失提醒"]}';
  }

  const prompt = [
    `你在帮求职者整理母简历「${canonical}」板块的新增内容。`,
    `该板块当前采用【${schema.mode === 'field' ? '键值对字段' : schema.mode === 'experience' ? '经历卡片（标题+要点）' : '扁平列表'}】模式。`,
    `转换规范：${schema.aiRuleHint}`,
    DE_AI_WRITING_RULES,
    '真实性铁律：',
    '1. 只能使用用户原文中的真实信息，严禁编造或补猜不存在的公司名、日期、数字、百分比、职级或工具名称。',
    '2. 若原文缺少时间、公司或量化结果，请放入 warnings 数组提醒用户补充，绝不要在正文里填充占位符或虚假数字。',
    params.customHint?.trim() ? `用户额外要求：${params.customHint.trim()}` : '',
    '',
    '用户原始输入：',
    rawText.slice(0, 3000),
    '',
    `请严格只输出合法 JSON（不要 Markdown 代码块）：\n${jsonSpec}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const res = await generateText({
      model,
      prompt,
      temperature: 0.2,
    });
    const cleaned = res.text
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '');
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const warnings = Array.isArray(parsed.warnings)
      ? parsed.warnings.map((w) => String(w ?? '').trim()).filter(Boolean).slice(0, 5)
      : [];

    const items: FormattedSectionDraftItem[] = [];
    if (schema.mode === 'field') {
      const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
      for (const entry of rawItems) {
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as { label?: unknown; value?: unknown };
        const label = squash(String(obj.label ?? ''));
        const value = squash(String(obj.value ?? ''));
        if (!value) continue;
        const canonicalLabel =
          KNOWN_FIELD_ALIASES[label.toLowerCase()] ?? KNOWN_FIELD_ALIASES[label] ?? (label || '其他');
        items.push({
          section: canonical,
          group: canonicalLabel,
          kind: 'field',
          text: canonicalLabel === '其他' ? value : `${canonicalLabel}：${value}`,
        });
      }
    } else if (schema.mode === 'experience') {
      const header = squash(String(parsed.header ?? ''));
      const grp = header || canonical;
      if (header) {
        items.push({
          section: canonical,
          group: grp,
          kind: 'header',
          text: header,
        });
      } else {
        warnings.push(`原文未包含「${canonical}」经历标题，请保存前补充标题行。`);
      }
      const bullets = Array.isArray(parsed.bullets) ? parsed.bullets : [];
      for (const b of bullets) {
        const line = squash(String(b ?? '').replace(/^\s*(?:[-•*·▪●◆+]|\d{1,2}[.)、])\s*/, ''));
        if (!line) continue;
        items.push({
          section: canonical,
          group: grp,
          kind: 'bullet',
          text: line,
        });
      }
    } else {
      const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
      for (const entry of rawItems) {
        const line = squash(String(entry ?? '').replace(/^\s*(?:[-•*·▪●◆+]|\d{1,2}[.)、])\s*/, ''));
        if (!line) continue;
        items.push({
          section: canonical,
          group: canonical,
          kind: 'bullet',
          text: line,
        });
      }
    }

    if (items.length === 0) {
      const local = formatSectionLocally(canonical, rawText);
      return {
        ...local,
        warnings: [...local.warnings, 'AI 未返回有效结构，已自动回退为本地规则解析。'],
      };
    }

    const risks: Array<{ itemIndex: number; flags: ProposalRiskFlag[] }> = [];
    items.forEach((item, idx) => {
      if (item.kind === 'bullet') {
        const flags = inspectRewriteRisks(rawText, item.text);
        if (flags.length > 0) {
          risks.push({ itemIndex: idx, flags });
        }
      }
    });

    return {
      section: canonical,
      mode: schema.mode,
      items,
      warnings,
      risks,
      usedModel: true,
    };
  } catch {
    const local = formatSectionLocally(canonical, rawText);
    return {
      ...local,
      warnings: [...local.warnings, 'AI 解析结果格式异常，已自动回退为本地规则解析。'],
    };
  }
}
