'use client';

import { useMemo, useState } from 'react';
import { Sparkles, Trash2, Plus, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { hasModel, modelHeaders, post } from '@/lib/career/client';
import {
  composeExperienceHeader,
  getSectionSchema,
  type FormatSectionResult,
  type FormattedSectionDraftItem,
} from '@/lib/career/section-schema-meta';
import type { ProposalRiskFlag } from '@/lib/career/types';
import { Notice } from './notice';

interface SectionAdderProps {
  section: string;
  existingGroups?: string[];
  revision: number;
  disabled: boolean;
  onAdded: () => Promise<void>;
  onClose: () => void;
}

interface FieldDraftRow {
  label: string;
  value: string;
}

export function SectionAdder({
  section,
  existingGroups = [],
  revision,
  disabled,
  onAdded,
  onClose,
}: SectionAdderProps) {
  const schema = useMemo(() => getSectionSchema(section), [section]);
  const [tab, setTab] = useState<'ai' | 'manual'>('ai');

  // AI / Freeform state
  const [rawText, setRawText] = useState('');
  const [customHint, setCustomHint] = useState('');
  const [formatting, setFormatting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [risks, setRisks] = useState<Array<{ itemIndex: number; flags: ProposalRiskFlag[] }>>([]);
  const [usedModel, setUsedModel] = useState<boolean | null>(null);

  // Editable structured preview (shared before save)
  const [previewReady, setPreviewReady] = useState(false);
  const [previewFields, setPreviewFields] = useState<FieldDraftRow[]>([]);
  const [previewHeader, setPreviewHeader] = useState('');
  const [previewBullets, setPreviewBullets] = useState<string[]>([]);

  // Manual Template Mode state
  const [manualFields, setManualFields] = useState<FieldDraftRow[]>([
    { label: schema.fieldPresets?.[0] ?? '姓名', value: '' },
  ]);
  const [manualOrg, setManualOrg] = useState('');
  const [manualRole, setManualRole] = useState('');
  const [manualPeriod, setManualPeriod] = useState('');
  const [manualBulletsText, setManualBulletsText] = useState('');
  const [manualFlatText, setManualFlatText] = useState('');

  const composedManualHeader = useMemo(
    () => composeExperienceHeader(section, { org: manualOrg, role: manualRole, period: manualPeriod }),
    [section, manualOrg, manualRole, manualPeriod],
  );

  function loadPreviewFromResult(res: FormatSectionResult) {
    setWarnings(res.warnings ?? []);
    setRisks(res.risks ?? []);
    setUsedModel(res.usedModel);
    if (schema.mode === 'field') {
      const rows = res.items.map((item) => {
        const m = /^([^：:]{1,14})[：:]\s*([\s\S]+)$/.exec(item.text);
        if (m) return { label: m[1].trim(), value: m[2].trim() };
        return { label: item.group || '其他', value: item.text };
      });
      setPreviewFields(rows.length > 0 ? rows : [{ label: '其他', value: '' }]);
    } else if (schema.mode === 'experience') {
      const headerItem = res.items.find((i) => i.kind === 'header');
      const bulletItems = res.items.filter((i) => i.kind !== 'header');
      setPreviewHeader(headerItem?.text ?? '');
      setPreviewBullets(bulletItems.map((b) => b.text));
    } else {
      setPreviewBullets(res.items.map((i) => i.text));
    }
    setPreviewReady(true);
  }

  async function runFormat(sourceText: string, switchToAiTab = false) {
    if (!sourceText.trim()) {
      setError('请先输入要转换的内容');
      return;
    }
    setFormatting(true);
    setError('');
    try {
      const res = await post<FormatSectionResult>(
        '/api/career/master/format-section',
        {
          section,
          rawText: sourceText,
          customHint: customHint.trim() || undefined,
        },
        hasModel() ? modelHeaders() : undefined,
      );
      if (switchToAiTab) {
        setRawText(sourceText);
        setTab('ai');
      }
      loadPreviewFromResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '转换失败');
    } finally {
      setFormatting(false);
    }
  }

  function buildAppendItemsFromPreview(): FormattedSectionDraftItem[] {
    if (schema.mode === 'field') {
      return previewFields
        .map((r) => ({ label: r.label.trim(), value: r.value.trim() }))
        .filter((r) => r.value)
        .map((r) => ({
          section,
          group: r.label || '基本信息',
          kind: 'field' as const,
          text: r.label && r.label !== '其他' ? `${r.label}：${r.value}` : r.value,
        }));
    }
    if (schema.mode === 'experience') {
      const hdr = previewHeader.trim();
      const grp = hdr || section;
      const items: FormattedSectionDraftItem[] = [];
      if (hdr) {
        items.push({ section, group: grp, kind: 'header', text: hdr });
      }
      for (const b of previewBullets) {
        const clean = b.trim();
        if (clean) items.push({ section, group: grp, kind: 'bullet', text: clean });
      }
      return items;
    }
    return previewBullets
      .map((b) => b.trim())
      .filter(Boolean)
      .map((text) => ({ section, group: section, kind: 'bullet' as const, text }));
  }

  function composeManualSourceText(): string {
    if (schema.mode === 'field') {
      return manualFields
        .map((r) => (r.value.trim() ? `${r.label.trim() || '其他'}：${r.value.trim()}` : ''))
        .filter(Boolean)
        .join('\n');
    }
    if (schema.mode === 'experience') {
      const bullets = manualBulletsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => `- ${l}`);
      return [composedManualHeader, ...bullets].filter(Boolean).join('\n');
    }
    return manualFlatText.trim();
  }

  function buildAppendItemsFromManual(): FormattedSectionDraftItem[] {
    if (schema.mode === 'field') {
      return manualFields
        .map((r) => ({ label: r.label.trim(), value: r.value.trim() }))
        .filter((r) => r.value)
        .map((r) => ({
          section,
          group: r.label || '基本信息',
          kind: 'field' as const,
          text: r.label && r.label !== '其他' ? `${r.label}：${r.value}` : r.value,
        }));
    }
    if (schema.mode === 'experience') {
      const hdr = composedManualHeader.trim();
      const grp = hdr || section;
      const items: FormattedSectionDraftItem[] = [];
      if (hdr) items.push({ section, group: grp, kind: 'header', text: hdr });
      for (const line of manualBulletsText.split(/\r?\n/)) {
        const clean = line.trim().replace(/^\s*[-•*·]\s*/, '');
        if (clean) items.push({ section, group: grp, kind: 'bullet', text: clean });
      }
      return items;
    }
    return manualFlatText
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^\s*[-•*·]\s*/, ''))
      .filter(Boolean)
      .map((text) => ({ section, group: section, kind: 'bullet' as const, text }));
  }

  async function saveItems(items: FormattedSectionDraftItem[]) {
    if (items.length === 0) {
      setError('请至少填写一条有效内容后再保存');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await post('/api/career/master/append', {
        baseRevision: revision,
        items,
      });
      await onAdded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4 space-y-3 dark:border-sky-900 dark:bg-sky-950/20">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              新增「{section}」
            </span>
            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-sky-800 border border-sky-200">
              {schema.mode === 'field'
                ? '字段键值对模式'
                : schema.mode === 'experience'
                  ? '经历标题 + 要点模式'
                  : '扁平条目模式'}
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{schema.formatGuide}</p>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setTab('ai')}
              className={`rounded-md px-2.5 py-1 ${
                tab === 'ai'
                  ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-600 dark:text-zinc-300'
              }`}
            >
              自由粘贴 / AI 一键转格式
            </button>
            <button
              type="button"
              onClick={() => setTab('manual')}
              className={`rounded-md px-2.5 py-1 ${
                tab === 'manual'
                  ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-600 dark:text-zinc-300'
              }`}
            >
              手动按模板填写
            </button>
          </div>
          <Button type="button" size="xs" variant="ghost" onClick={onClose}>
            收起
          </Button>
        </div>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      {tab === 'ai' && (
        <div className="space-y-3">
          <Textarea
            rows={4}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={schema.placeholder}
            className="bg-white dark:bg-zinc-950"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={customHint}
              onChange={(e) => setCustomHint(e.target.value)}
              placeholder="可选：给 AI 的整理要求（例如：保留所有量化数字 / 拆成 3 条要点）"
              className="h-8 flex-1 min-w-[220px] bg-white text-xs dark:bg-zinc-950"
            />
            <Button
              type="button"
              size="sm"
              disabled={disabled || formatting || saving || !rawText.trim()}
              onClick={() => void runFormat(rawText)}
            >
              <Sparkles className="mr-1.5 h-3.5 w-3.5" />
              {formatting ? '正在转换格式…' : `AI 一键转为「${section}」支持格式`}
            </Button>
          </div>

          {previewReady && (
            <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  转换结果预览（可直接微调，确认后写入母简历）
                </span>
                {usedModel !== null && (
                  <span className="rounded bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600">
                    {usedModel ? 'AI 智能结构化 + 去AI味校验' : '本地结构化规则解析'}
                  </span>
                )}
              </div>

              {warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-0.5">
                  {warnings.map((w, idx) => (
                    <div key={idx}>• {w}</div>
                  ))}
                </div>
              )}

              {risks.length > 0 && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 space-y-1">
                  <div className="font-semibold">事实防伪红标提示（请核对后再确认保存）：</div>
                  {risks.map((r) => (
                    <div key={r.itemIndex}>
                      第 {r.itemIndex + 1} 项：
                      {r.flags.map((f) => f.label).join('、')}
                    </div>
                  ))}
                </div>
              )}

              {schema.mode === 'field' && (
                <div className="space-y-2">
                  {previewFields.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <Input
                        list={`field-presets-${section}`}
                        value={row.label}
                        onChange={(e) => {
                          const next = [...previewFields];
                          next[idx] = { ...row, label: e.target.value };
                          setPreviewFields(next);
                        }}
                        placeholder="字段名"
                        className="h-8 w-28 text-xs"
                      />
                      <Input
                        value={row.value}
                        onChange={(e) => {
                          const next = [...previewFields];
                          next[idx] = { ...row, value: e.target.value };
                          setPreviewFields(next);
                        }}
                        placeholder="字段内容"
                        className="h-8 flex-1 text-xs"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          setPreviewFields((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      setPreviewFields((prev) => [...prev, { label: '其他', value: '' }])
                    }
                  >
                    <Plus className="mr-1 h-3 w-3" /> 加一项字段
                  </Button>
                </div>
              )}

              {schema.mode === 'experience' && (
                <div className="space-y-2.5">
                  <div>
                    <Label className="text-xs">经历标题行（系统将自动提取机构/岗位/起止时间）</Label>
                    <Input
                      value={previewHeader}
                      onChange={(e) => setPreviewHeader(e.target.value)}
                      placeholder="例如：AI产品经理｜星河数科　2023.03—2025.08"
                      className="mt-1 h-8 text-xs font-medium"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">条目要点（{previewBullets.length} 条）</Label>
                    {previewBullets.map((bullet, idx) => (
                      <div key={idx} className="flex items-start gap-2">
                        <span className="mt-2 text-xs text-zinc-400">{idx + 1}.</span>
                        <Textarea
                          rows={2}
                          value={bullet}
                          onChange={(e) => {
                            const next = [...previewBullets];
                            next[idx] = e.target.value;
                            setPreviewBullets(next);
                          }}
                          className="flex-1 text-xs"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setPreviewBullets((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setPreviewBullets((prev) => [...prev, ''])}
                    >
                      <Plus className="mr-1 h-3 w-3" /> 加一条要点
                    </Button>
                  </div>
                </div>
              )}

              {schema.mode === 'flat' && (
                <div className="space-y-1.5">
                  {previewBullets.map((line, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <span className="mt-2 text-xs text-zinc-400">{idx + 1}.</span>
                      <Textarea
                        rows={2}
                        value={line}
                        onChange={(e) => {
                          const next = [...previewBullets];
                          next[idx] = e.target.value;
                          setPreviewBullets(next);
                        }}
                        className="flex-1 text-xs"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          setPreviewBullets((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setPreviewBullets((prev) => [...prev, ''])}
                  >
                    <Plus className="mr-1 h-3 w-3" /> 加一条
                  </Button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-zinc-100">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setPreviewReady(false)}
                >
                  清空预览
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled || saving}
                  onClick={() => void saveItems(buildAppendItemsFromPreview())}
                >
                  {saving ? '保存中…' : `确认加入「${section}」`}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'manual' && (
        <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
          {schema.mode === 'field' && (
            <div className="space-y-2">
              {manualFields.map((row, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    list={`field-presets-${section}`}
                    value={row.label}
                    onChange={(e) => {
                      const next = [...manualFields];
                      next[idx] = { ...row, label: e.target.value };
                      setManualFields(next);
                    }}
                    placeholder="字段名"
                    className="h-8 w-28 text-xs"
                  />
                  <Input
                    value={row.value}
                    onChange={(e) => {
                      const next = [...manualFields];
                      next[idx] = { ...row, value: e.target.value };
                      setManualFields(next);
                    }}
                    placeholder="填写对应内容"
                    className="h-8 flex-1 text-xs"
                  />
                  {manualFields.length > 1 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setManualFields((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                    </Button>
                  )}
                </div>
              ))}
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  setManualFields((prev) => [...prev, { label: '求职意向', value: '' }])
                }
              >
                <Plus className="mr-1 h-3 w-3" /> 添加更多字段
              </Button>
            </div>
          )}

          {schema.mode === 'experience' && (
            <div className="space-y-3">
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div>
                  <Label className="text-xs">{schema.manualFields?.orgLabel ?? '单位/项目名'}</Label>
                  <Input
                    value={manualOrg}
                    onChange={(e) => setManualOrg(e.target.value)}
                    placeholder={schema.manualFields?.orgPlaceholder}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">{schema.manualFields?.roleLabel ?? '岗位/角色'}</Label>
                  <Input
                    value={manualRole}
                    onChange={(e) => setManualRole(e.target.value)}
                    placeholder={schema.manualFields?.rolePlaceholder}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">{schema.manualFields?.periodLabel ?? '起止时间'}</Label>
                  <Input
                    value={manualPeriod}
                    onChange={(e) => setManualPeriod(e.target.value)}
                    placeholder={schema.manualFields?.periodPlaceholder}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
              </div>
              {existingGroups.length > 0 && (
                <div className="text-[11px] text-zinc-500">
                  自动生成规范标题：
                  <span className="ml-1 font-medium text-zinc-900 dark:text-zinc-100">
                    {composedManualHeader || '（请填写上方字段）'}
                  </span>
                </div>
              )}
              <div>
                <Label className="text-xs">要点内容（每行一条，支持直接保存或点下方让 AI 润色拆点）</Label>
                <Textarea
                  rows={4}
                  value={manualBulletsText}
                  onChange={(e) => setManualBulletsText(e.target.value)}
                  placeholder={schema.manualFields?.bulletsPlaceholder}
                  className="mt-1 text-xs"
                />
              </div>
            </div>
          )}

          {schema.mode === 'flat' && (
            <div>
              <Label className="text-xs">条目内容（每行一条）</Label>
              <Textarea
                rows={4}
                value={manualFlatText}
                onChange={(e) => setManualFlatText(e.target.value)}
                placeholder={schema.placeholder}
                className="mt-1 text-xs"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || formatting || saving || !composeManualSourceText().trim()}
              onClick={() => void runFormat(composeManualSourceText(), true)}
            >
              <Wand2 className="mr-1.5 h-3.5 w-3.5" />
              AI 一键规范化后预览
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={disabled || saving || buildAppendItemsFromManual().length === 0}
              onClick={() => void saveItems(buildAppendItemsFromManual())}
            >
              {saving ? '保存中…' : `直接加入「${section}」`}
            </Button>
          </div>
        </div>
      )}

      {schema.fieldPresets && (
        <datalist id={`field-presets-${section}`}>
          {schema.fieldPresets.map((preset) => (
            <option key={preset} value={preset} />
          ))}
        </datalist>
      )}
    </div>
  );
}
