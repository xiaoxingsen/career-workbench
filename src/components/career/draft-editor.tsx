'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useRouter } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { InterviewerPicker } from '@/components/interview/interviewer-picker';
import type { InterviewerConfig } from '@/types/interview';
import { Notice } from './notice';
import { Sources } from './sources';
import { FileCheckPanel } from './file-check-panel';
import { downloadFinal, formatTime, post, put, request } from '@/lib/career/client';
import type { Draft, Evidence, Fact, Overrides, Pick, Requirement } from '@/lib/career/types';

/**
 * One version of a résumé made for a job. The full résumé is shown first;
 * why each paragraph was chosen, where it came from and what is missing are
 * there when asked for, and none of it is ever exported.
 */

export interface DraftView extends Draft {
  editedInEditor: boolean;
  previewText: string;
  requirements: Requirement[];
}

export interface FinalView {
  id: string;
  draftId: string;
  version: number;
  company: string;
  title: string;
  pageCount: number;
  createdAt: string;
}

const EVIDENCE: Record<Evidence['type'], { label: string; className: string }> = {
  direct: { label: '直接经验', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' },
  transferable: { label: '部分对应／可迁移', className: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' },
  gap: { label: '缺证据', className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' },
};

export function DraftEditor({ draftId, onRegenerate }: { draftId: string; onRegenerate?: () => void }) {
  const params = useParams<{ locale?: string }>();
  const locale = typeof params?.locale === 'string' && params.locale ? params.locale : 'zh';
  const [draft, setDraft] = useState<DraftView | null>(null);
  const [finals, setFinals] = useState<FinalView[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [replacing, setReplacing] = useState<string | null>(null);
  const [openSources, setOpenSources] = useState<string | null>(null);
  const [showWhy, setShowWhy] = useState(false);
  const [showUnused, setShowUnused] = useState(false);
  const [showProof, setShowProof] = useState(false);

  const load = useCallback(async () => {
    try {
      setDraft(await request<DraftView>(`/api/career/drafts/${draftId}`));
      const all = await request<FinalView[]>('/api/career/finals');
      setFinals(all.filter((item) => item.draftId === draftId));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取稿件失败');
    }
  }, [draftId]);

  useEffect(() => {
    void load();
  }, [load]);

  const revise = async (patch: Overrides, done?: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      // Send the revision this page was built from: the server refuses the save
      // if another window wrote in between, instead of silently overwriting it.
      setDraft(await put<DraftView>(`/api/career/drafts/${draftId}`, {
        ...patch,
        expectedRevision: draft?.revision,
      }));
      setEditing(null);
      setReplacing(null);
      if (done) setNotice(done);
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败';
      // The text stays in the editor: reloading would throw away what was typed.
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const finalize = async () => {
    if (!draft) return;
    const warning = draft.provisional
      ? '这份稿里有暂用、尚未核准的职称、时间或联系方式。仍要定稿吗？核准后可以重新生成并再定一版。'
      : '定稿后这一版的内容和导出文件会固定下来，之后的修改会生成新的一版。';
    if (!window.confirm(warning)) return;
    setBusy(true);
    setError('');
    try {
      const made = await post<FinalView>(`/api/career/drafts/${draftId}/final`);
      setNotice(`已定稿为第 ${made.version} 版，PDF 共 ${made.pageCount} 页。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '定稿失败');
    } finally {
      setBusy(false);
    }
  };

  if (error && !draft) return <Notice tone="error">{error}</Notice>;
  if (!draft) return <p className="py-6 text-sm text-zinc-500">正在读取稿件…</p>;

  const factOf = (id: string) => draft.facts.find((fact) => fact.id === id);
  const removed = (draft.overrides.removed ?? []).filter((id) => factOf(id));
  const picked = new Set(draft.picks.map((pick) => pick.factId));
  const unused = draft.facts.filter((fact) => fact.kind === 'bullet' && fact.section !== '求职意向' && !picked.has(fact.id) && !removed.includes(fact.id));

  /** The paragraphs the user may put in place of one: the same experience first. */
  const alternatives = (pick: Pick): Fact[] => {
    const group = factOf(pick.factId)?.group;
    const same = unused.filter((fact) => fact.group === group);
    const others = unused.filter((fact) => fact.group !== group && !sameClaim(fact, factOf(pick.factId))).slice(0, 6);
    return [...same.slice(0, 6), ...others];
  };

  const move = (pick: Pick, step: -1 | 1) => {
    const fact = factOf(pick.factId);
    const siblings = draft.picks.filter((other) => factOf(other.factId)?.group === fact?.group && factOf(other.factId)?.kind === fact?.kind);
    const index = siblings.findIndex((other) => other.factId === pick.factId);
    const target = siblings[index + step];
    if (!target) return;
    const order = draft.picks.map((other) => other.factId);
    order[draft.picks.indexOf(pick)] = target.factId;
    order[draft.picks.indexOf(target)] = pick.factId;
    void revise({ order }, '已调整顺序');
  };

  let lastGroup = '';

  return (
    <div className="space-y-5">
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            {draft.company} · {draft.jobTitle}
            <span className="ml-2 text-sm font-normal text-zinc-500">第 {draft.version} 版 · {formatTime(draft.updatedAt)}</span>
          </h2>
          <p className="mt-1 text-sm text-zinc-500">
            {draft.pages === 0 ? '不限（内容优先）' : `${draft.pages} 页版式`} · PDF 实际 {draft.pageCount > 0 ? `${draft.pageCount} 页` : '页数待排版确认'} · {draft.mode === 'model' ? '模型建议改写（已逐句核对）' : '本地选材，句子保持原文'} · 基于母稿第 {draft.masterRevision} 次修订
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {onRegenerate && (
            <Button variant="outline" onClick={onRegenerate}>
              重新生成
            </Button>
          )}
          <Button variant="outline" onClick={() => window.open(`/${locale}/editor/${draft.resumeId}`, '_blank')}>
            在完整编辑器中排版
          </Button>
          <Button disabled={busy} onClick={() => void finalize()}>
            定稿
          </Button>
        </div>
      </div>

      {draft.provisional && <Notice tone="info">这份稿用到了暂用、待你核准的职称、时间或联系方式。定稿前请到「母简历」核准。</Notice>}
      {draft.editedInEditor && <Notice tone="info">你在完整编辑器里改过这一版。定稿和导出以编辑器里的内容为准；在这里增删段落会按下面的取舍重新组稿。</Notice>}

      <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <h3 className="mb-2 text-sm font-semibold text-zinc-700 dark:text-zinc-300">简历正文</h3>
          <pre className="whitespace-pre-wrap font-sans text-[13px] leading-6 text-zinc-900 dark:text-zinc-100">{draft.previewText}</pre>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setShowWhy((value) => !value)}>
              {showWhy ? '收起' : '展开'}入选原因与来源
            </Button>
            <Button variant="outline" size="sm" onClick={() => setShowUnused((value) => !value)}>
              {showUnused ? '收起' : '查看'}未选用的段落
            </Button>
            <Button variant="outline" size="sm" onClick={() => setShowProof((value) => !value)}>
              {showProof ? '收起' : '查看'}这份材料能证明什么
            </Button>
          </div>

          {showProof && <ProofPanel draft={draft} />}

          <div className="max-h-[60vh] space-y-1 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-950">
            {draft.picks
              .filter((pick) => factOf(pick.factId)?.kind === 'bullet' && factOf(pick.factId)?.section !== '专业技能' && factOf(pick.factId)?.section !== '个人简介')
              .map((pick) => {
                const fact = factOf(pick.factId);
                if (!fact) return null;
                const heading = fact.group !== lastGroup ? fact.group : '';
                lastGroup = fact.group;
                return (
                  <div key={pick.factId} className="rounded-md px-2 py-1.5 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                    {heading && <div className="pt-1 text-xs font-medium text-zinc-400">{heading}</div>}
                    {editing === pick.factId ? (
                      <div className="space-y-2">
                        <Textarea autoFocus value={editText} rows={3} onChange={(event) => setEditText(event.target.value)} />
                        <div className="flex gap-2">
                          <Button size="xs" disabled={busy || !editText.trim()} onClick={() => void revise({ edits: { [pick.factId]: editText } }, '已保存你的修改')}>
                            保存
                          </Button>
                          <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="text-sm leading-6 text-zinc-800 dark:text-zinc-200">
                          {pick.text}
                          {pick.text !== pick.original && <span className="ml-1 text-xs text-sky-700 dark:text-sky-300">已改</span>}
                        </p>
                        {(showWhy || pick.reason === '你手动选入') && (
                          <p className="text-xs text-zinc-500">
                            {pick.reason}
                            {showWhy && openSources === pick.factId && (
                              <span className="block">
                                <Sources sources={fact.sources} delivery={fact.delivery} />
                              </span>
                            )}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {showWhy && (
                            <Button variant="ghost" size="icon-xs" title="来源" onClick={() => setOpenSources(openSources === pick.factId ? null : pick.factId)}>
                              来源
                            </Button>
                          )}
                          <Button variant="ghost" size="xs" onClick={() => void move(pick, -1)}>
                            上移
                          </Button>
                          <Button variant="ghost" size="xs" onClick={() => void move(pick, 1)}>
                            下移
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              setReplacing(replacing === pick.factId ? null : pick.factId);
                            }}
                          >
                            替换
                          </Button>
                          <Button variant="ghost" size="xs" disabled={pick.text === pick.original} onClick={() => void revise({ restore: [pick.factId] }, '已换回原文')}>
                            换回原文
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              setEditText(pick.text);
                              setEditing(pick.factId);
                            }}
                          >
                            修改这句
                          </Button>
                          <Button variant="ghost" size="xs" onClick={() => void revise({ removed: [pick.factId] }, '已删除这一段')}>
                            删除
                          </Button>
                        </div>
                      </>
                    )}
                    {replacing === pick.factId && (
                      <div className="mt-1 space-y-1 rounded-md bg-zinc-50 p-2 dark:bg-zinc-900">
                        <p className="text-xs text-zinc-500">换用母稿里的另一段（先列同一段经历的）：</p>
                        {alternatives(pick).length === 0 && <p className="text-xs text-zinc-400">没有可替换的段落。</p>}
                        {alternatives(pick).map((fact) => (
                          <button
                            key={fact.id}
                            type="button"
                            className="block w-full rounded px-2 py-1 text-left text-xs text-zinc-700 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            onClick={() => void revise({ pinned: [fact.id], removed: [pick.factId] }, '已替换')}
                          >
                            {fact.text}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            {removed.length > 0 && (
              <div className="mt-2 border-t border-dashed border-zinc-200 pt-2 dark:border-zinc-800">
                <p className="px-2 text-xs text-zinc-400">已删除</p>
                {removed.map((id) => (
                  <div key={id} className="flex items-center gap-2 px-2 py-1 text-xs text-zinc-500 line-through decoration-zinc-300">
                    <span className="flex-1">{factOf(id)?.text}</span>
                    <Button variant="ghost" size="xs" onClick={() => void revise({ unremoved: [id] }, '已恢复这一段')}>
                      恢复
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {showUnused && (
            <div className="max-h-[40vh] space-y-1 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="px-2 pb-1 text-xs text-zinc-500">母稿里这次没用上的段落（共 {unused.length}）。选入后会固定保留，直到你删除。</p>
              {unused.map((fact) => (
                <div key={fact.id} className="flex items-start gap-2 rounded-md px-2 py-1.5">
                  <span className="flex-1 text-xs leading-5 text-zinc-600 dark:text-zinc-400">
                    <span className="mr-1 text-zinc-400">{fact.group.slice(0, 18)}</span>
                    {fact.text}
                  </span>
                  <Button variant="outline" size="xs" onClick={() => void revise({ pinned: [fact.id] }, '已选入这一段')}>
                    选入
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <h3 className="mb-2 text-sm font-semibold text-zinc-700 dark:text-zinc-300">导出与模拟面试</h3>
        <p className="mb-3 text-xs text-zinc-500">定稿会同时生成 Word 和 PDF，内容完全一致。定稿后改动母简历或这一版稿件，都不会改变已定稿的内容、文件和面试所读的简历。</p>
        <p className="mb-3 text-xs text-zinc-500">页数按 PDF 版计算。Word 版由 Word 重新排版，留白更大，内容接近一页时通常会多出半页到一页；需要严格控制在指定页数时以 PDF 投递。</p>
        {finals.length === 0 ? (
          <p className="text-sm text-zinc-500">这一版还没有定稿。</p>
        ) : (
          <div className="space-y-2">
            {finals.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-md bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-900">
                <span className="font-medium text-zinc-900 dark:text-zinc-100">第 {item.version} 版</span>
                <span className="text-xs text-zinc-500">{formatTime(item.createdAt)} · PDF {item.pageCount} 页</span>
                <span className="flex-1" />
                <Button variant="outline" size="xs" onClick={() => void downloadFinal(item.id, 'docx').catch((err) => setError(err.message))}>
                  下载 Word
                </Button>
                <Button variant="outline" size="xs" onClick={() => void downloadFinal(item.id, 'pdf').catch((err) => setError(err.message))}>
                  下载 PDF
                </Button>
                <FileCheckPanel finalId={item.id} resumeId={draft.resumeId} />
                <InterviewStarter finalId={item.id} />
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** What the material proves for this job, sentence by sentence of the JD, and what is missing. */
function ProofPanel({ draft }: { draft: DraftView }) {
  const order = ['direct', 'transferable', 'gap'];
  const list = [...draft.evidence].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  return (
    <div className="max-h-[45vh] space-y-2 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-3 text-sm dark:border-zinc-800 dark:bg-zinc-950">
      <p className="text-xs text-zinc-500">按招聘原文逐句对照。只在这里看，不会出现在导出的简历里。</p>
      {list.map((item) => {
        const requirement = draft.requirements.find((entry) => entry.id === item.requirementId);
        if (!requirement) return null;
        const style = EVIDENCE[item.type];
        return (
          <div key={item.requirementId} className="rounded-md px-2 py-1.5">
            <div className="flex items-start gap-2">
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${style.className}`}>{style.label}</span>
              <span className="text-xs text-zinc-500">{requirement.kind}</span>
            </div>
            <p className="mt-0.5 text-zinc-800 dark:text-zinc-200">{requirement.text}</p>
            <p className="text-xs text-zinc-500">{item.note}</p>
          </div>
        );
      })}
    </div>
  );
}

/** Practice from a final: the interviewer reads the résumé exactly as it was sent. */
export function InterviewStarter({ finalId }: { finalId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<InterviewerConfig[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      // Send the configs as the presets define them. Dropping title/style/focusAreas
      // here is what made the first chat call fail on 714b19e: the round was stored
      // half-empty and the prompt builder threw before any model call.
      const interviewers: InterviewerConfig[] = selected;
      const { sessionId } = await post<{ sessionId: string }>(`/api/career/finals/${finalId}/interview`, { interviewers });
      router.push(`/interview/${sessionId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法开始面试');
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button variant="outline" size="xs" onClick={() => setOpen(true)}>
        从这版开始模拟面试
      </Button>
    );
  }
  return (
    <div className="w-full rounded-md border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
      <p className="mb-2 text-xs text-zinc-500">面试官读到的简历和岗位描述，就是这一版定稿时的内容。</p>
      <InterviewerPicker selected={selected} onChange={setSelected} />
      {error && (
        <div className="mt-2">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <Button size="sm" disabled={busy || selected.length === 0} onClick={() => void start()}>
          开始练习
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          取消
        </Button>
      </div>
    </div>
  );
}

/** Two wordings of one claim: offering one in place of the other changes nothing. */
function sameClaim(a: Fact, b?: Fact): boolean {
  if (!b) return false;
  return a.group === b.group && a.text.replace(/[\s\p{P}]/gu, '').slice(0, 12) === b.text.replace(/[\s\p{P}]/gu, '').slice(0, 12);
}
