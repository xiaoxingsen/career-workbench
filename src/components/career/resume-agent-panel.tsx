'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  Database,
  FileText,
  History,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { hasModel } from '@/lib/career/client';
import { compressImageFileToAttachment } from '@/lib/career/image-compress';
import { MATERIAL_ROLE_BADGE, type ReferenceMaterialView } from '@/lib/career/materials-types';
import {
  listAllAgentSkills,
  resolveEnabledAgentSkills,
} from '@/lib/career/optimizer/agent-skills';
import { computeTextDiffSegments } from '@/lib/career/optimizer/inline-edit-presets';
import { normalizeAgentSessionThreads } from '@/lib/career/optimizer/agent-threads';
import { recommendPromptPackKeyForJob } from '@/lib/career/optimizer/pm-rubric';
import {
  listAllSynthesisStrategies,
  resolveSynthesisStrategy,
} from '@/lib/career/optimizer/synthesis-presets';
import type { PromptPackView } from '@/lib/career/optimizer/types';
import {
  formatCostCny,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from '@/lib/career/optimizer/telemetry';
import { checkModelVisionSupport } from '@/lib/career/optimizer/vision-support';
import {
  clampComposerTextareaPx,
  clampDrawerHeightPx,
  clampThreadSidebarPx,
  DEFAULT_STUDIO_LAYOUT,
  loadStudioLayoutPrefs,
  saveStudioLayoutPrefs,
} from '@/lib/career/studio-layout';
import type {
  AgentDetectedIntent,
  AgentExecutionTier,
  AgentImageAttachment,
  AgentSkillDefinition,
  Draft,
  HolisticSelectedMaterialItem,
  InlineEditSuggestionItem,
  Job,
  LockedResumeItem,
  QuotedResumeTarget,
  ResumeAgentMessage,
  ResumeAgentToolTrace,
  SynthesisScaleId,
} from '@/lib/career/types';
import { useSettingsStore } from '@/stores/settings-store';
import { HolisticTelemetryPanel, type HolisticStreamStage } from './holistic-telemetry-panel';
import { ResizableSplitHandle } from './resizable-split-handle';

type ActiveDrawer = 'none' | 'materials_provenance' | 'metrics' | 'snapshots' | 'jd';

export interface PendingAgentUserMessage {
  content: string;
  attachments?: AgentImageAttachment[];
  skillId?: string;
  confirmProposedAction?: boolean;
  status: 'sending' | 'error';
  error?: string;
}

interface ResumeAgentPanelProps {
  draft: Draft & {
    latestMasterRevision: number;
    provisional: boolean;
    editedInEditor: boolean;
    previewText: string;
  };
  job: Job | null;
  allMaterials: ReferenceMaterialView[];
  pinnedMaterialIds: string[];
  onChangePinnedMaterialIds: (nextIds: string[]) => void;
  synthesisScaleId: SynthesisScaleId;
  onChangeSynthesisScaleId: (scaleId: SynthesisScaleId) => void;
  promptPacks?: PromptPackView[];
  promptPackId?: string;
  onChangePromptPackId?: (packId: string) => void;
  scaleChangedPendingRecompose?: boolean;
  onDismissScalePrompt?: () => void;
  composing: boolean;
  agentRunning: boolean;
  threadBusy?: boolean;
  rollingBackId: string | null;
  streamStage: HolisticStreamStage;
  stageMessage: string;
  liveSectionHint: string;
  elapsedMs: number;
  reasoningStream: string;
  outputStream: string;
  streamMaterials: HolisticSelectedMaterialItem[];
  liveTelemetry: HolisticTelemetrySnapshot | null;
  liveToolTraces: ResumeAgentToolTrace[];
  liveIntent?: AgentDetectedIntent | null;
  liveExecutionTier?: AgentExecutionTier | null;
  liveReplyMarkdown?: string;
  quotedTarget?: QuotedResumeTarget | null;
  onClearQuotedTarget?: () => void;
  lockedItems?: LockedResumeItem[];
  onAdoptInlineSuggestion?: (sug: InlineEditSuggestionItem, lockAfterAdopt: boolean) => void;
  onDismissInlineSuggestion?: (messageId: string, sugId: string) => void;
  activeModelId?: string;
  activeBaseURL?: string;
  customRate: CustomModelPricingOverride | null;
  onSaveCustomRate: (rate: CustomModelPricingOverride | null) => void;
  onRunCompose: (opts?: { allowLocalFallback?: boolean }) => void;
  onSendAgentMessage: (
    message: string,
    opts?: {
      skillId?: string;
      confirmProposedAction?: boolean;
      attachments?: AgentImageAttachment[];
      quotedTarget?: QuotedResumeTarget;
      threadId?: string;
    },
  ) => Promise<boolean> | void;
  pendingUserMessage?: PendingAgentUserMessage | null;
  onDismissPendingMessage?: () => void;
  onStopActiveRun: () => void;
  onRollbackSnapshot: (snapshotId: string) => void;
  onCreateThread: () => Promise<void> | void;
  onSwitchThread: (threadId: string) => Promise<void> | void;
  onRenameThread: (threadId: string, title: string) => Promise<void> | void;
  onDeleteThread: (threadId: string) => Promise<void> | void;
}

export function ResumeAgentPanel({
  draft,
  job,
  allMaterials,
  pinnedMaterialIds,
  onChangePinnedMaterialIds,
  synthesisScaleId,
  onChangeSynthesisScaleId,
  promptPacks = [],
  promptPackId = 'auto',
  onChangePromptPackId,
  scaleChangedPendingRecompose = false,
  onDismissScalePrompt,
  composing,
  agentRunning,
  threadBusy = false,
  rollingBackId,
  streamStage,
  stageMessage,
  liveSectionHint,
  elapsedMs,
  reasoningStream,
  outputStream,
  streamMaterials,
  liveTelemetry,
  liveToolTraces,
  liveIntent,
  liveExecutionTier = null,
  liveReplyMarkdown = '',
  quotedTarget = null,
  onClearQuotedTarget,
  lockedItems = [],
  onAdoptInlineSuggestion,
  onDismissInlineSuggestion,
  activeModelId,
  activeBaseURL,
  customRate,
  onSaveCustomRate,
  onRunCompose,
  onSendAgentMessage,
  pendingUserMessage = null,
  onDismissPendingMessage,
  onStopActiveRun,
  onRollbackSnapshot,
  onCreateThread,
  onSwitchThread,
  onRenameThread,
  onDeleteThread,
}: ResumeAgentPanelProps) {
  const aiProvider = useSettingsStore((s) => s.aiProvider);
  const aiModel = useSettingsStore((s) => s.aiModel);
  const customProviders = useSettingsStore((s) => s.customProviders);

  const customStrategies = useSettingsStore((s) => s.customSynthesisStrategies);
  const addCustomStrategy = useSettingsStore((s) => s.addCustomSynthesisStrategy);
  const removeCustomStrategy = useSettingsStore((s) => s.removeCustomSynthesisStrategy);
  const setDefaultSynthesisScaleId = useSettingsStore((s) => s.setDefaultSynthesisScaleId);

  const customAgentSkills = useSettingsStore((s) => s.customAgentSkills);
  const disabledSkillIds = useSettingsStore((s) => s.disabledSkillIds);
  const addCustomAgentSkill = useSettingsStore((s) => s.addCustomAgentSkill);
  const removeCustomAgentSkill = useSettingsStore((s) => s.removeCustomAgentSkill);
  const toggleAgentSkill = useSettingsStore((s) => s.toggleAgentSkill);

  const activeCustomProvider = useMemo(
    () => customProviders.find((p) => p.id === aiProvider),
    [customProviders, aiProvider],
  );
  const resolvedModelId = activeModelId || aiModel || '';
  const visionCheck = useMemo(
    () =>
      checkModelVisionSupport({
        provider: aiProvider,
        model: resolvedModelId,
        customSupportsVision: activeCustomProvider?.supportsVision ?? null,
      }),
    [aiProvider, resolvedModelId, activeCustomProvider?.supportsVision],
  );

  const allStrategies = useMemo(
    () => listAllSynthesisStrategies(customStrategies),
    [customStrategies],
  );
  const activeStrategy = useMemo(
    () => resolveSynthesisStrategy(synthesisScaleId, customStrategies),
    [synthesisScaleId, customStrategies],
  );

  const allSkills = useMemo(
    () => listAllAgentSkills(customAgentSkills, disabledSkillIds),
    [customAgentSkills, disabledSkillIds],
  );
  const enabledSkills = useMemo(
    () => resolveEnabledAgentSkills(customAgentSkills, disabledSkillIds),
    [customAgentSkills, disabledSkillIds],
  );

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeSlashIdx, setActiveSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingThreadTitle, setEditingThreadTitle] = useState('');

  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>('none');
  const [matSubTab, setMatSubTab] = useState<'provenance' | 'sources'>('provenance');
  const [matSearch, setMatSearch] = useState('');
  const [inputText, setInputText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<AgentImageAttachment[]>([]);
  const [forceSendVision, setForceSendVision] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<AgentImageAttachment | null>(null);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [telemetryExpanded, setTelemetryExpanded] = useState(true);

  const [showCustomScaleForm, setShowCustomScaleForm] = useState(false);
  const [customFormName, setCustomFormName] = useState('');
  const [customFormDesc, setCustomFormDesc] = useState('');
  const [customFormWork, setCustomFormWork] = useState(
    '【工作经历策略】保持公司名、时间与头衔锁死；在真实雇主下允许融合亲历素材与行业方案切片补充职责要点。',
  );
  const [customFormProj, setCustomFormProj] = useState(
    '【项目经历策略】打通底稿、亲历素材与行业参考，综合拼接 2~3 段高匹配项目经历，禁止照搬外部竞品作雇主。',
  );

  const [showSkillManager, setShowSkillManager] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillSlash, setNewSkillSlash] = useState('');
  const [newSkillDesc, setNewSkillDesc] = useState('');
  const [newSkillPolicy, setNewSkillPolicy] =
    useState<AgentSkillDefinition['executionPolicy']>('mutate_allowed');
  const [newSkillPrompt, setNewSkillPrompt] = useState('');
  const [newSkillKeywords, setNewSkillKeywords] = useState('');

  const plan = draft.overrides?.holisticPlan;
  const session = draft.overrides?.agentSession;
  const provenance = plan?.provenance ?? [];
  const metricsToVerify = plan?.metricsToVerify ?? [];
  const selectedMaterials = plan?.selectedMaterials ?? [];
  const snapshots = session?.snapshots ?? [];
  const normalizedThreads = useMemo(() => normalizeAgentSessionThreads(session), [session]);
  const threads = normalizedThreads.threads;
  const activeThread = normalizedThreads.activeThread;
  const activeThreadId = normalizedThreads.activeThreadId;
  const messages = activeThread?.messages ?? session?.messages ?? [];
  const activeSnapshotId = session?.activeSnapshotId;

  const isBusy = composing || agentRunning;
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [showScrollControls, setShowScrollControls] = useState(false);

  const [threadSidebarPx, setThreadSidebarPx] = useState(DEFAULT_STUDIO_LAYOUT.threadSidebarPx);
  const [drawerHeightPx, setDrawerHeightPx] = useState(DEFAULT_STUDIO_LAYOUT.drawerHeightPx);
  const [composerTextareaPx, setComposerTextareaPx] = useState(
    DEFAULT_STUDIO_LAYOUT.composerTextareaPx,
  );
  const threadSidebarPxRef = useRef(threadSidebarPx);
  const drawerHeightPxRef = useRef(drawerHeightPx);
  const composerTextareaPxRef = useRef(composerTextareaPx);
  threadSidebarPxRef.current = threadSidebarPx;
  drawerHeightPxRef.current = drawerHeightPx;
  composerTextareaPxRef.current = composerTextareaPx;

  useEffect(() => {
    const prefs = loadStudioLayoutPrefs();
    setThreadSidebarPx(prefs.threadSidebarPx);
    setDrawerHeightPx(prefs.drawerHeightPx);
    setComposerTextareaPx(prefs.composerTextareaPx);
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsNearBottom(distFromBottom < 110);
    setShowScrollControls(el.scrollHeight > el.clientHeight + 120);
  }, []);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    setShowScrollControls(el.scrollHeight > el.clientHeight + 120);
    if (isNearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [
    messages.length,
    isBusy,
    liveToolTraces.length,
    reasoningStream.length,
    pendingUserMessage?.status,
    pendingUserMessage?.content,
    activeThreadId,
    isNearBottom,
  ]);

  const scrollToTop = () => {
    chatScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const scrollToBottom = () => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setIsNearBottom(true);
  };

  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    if (!q) return allMaterials;
    return allMaterials.filter((m) =>
      `${m.title} ${m.category} ${m.summary} ${m.domains.join(' ')}`.toLowerCase().includes(q),
    );
  }, [allMaterials, matSearch]);

  const recommendedStyle = useMemo(
    () =>
      recommendPromptPackKeyForJob({
        title: job?.title || draft.jobTitle,
        company: job?.company || draft.company,
        jd: job?.jd,
      }),
    [job?.title, job?.company, job?.jd, draft.jobTitle, draft.company],
  );
  const recommendedStyleKey = recommendedStyle.packKey;
  const builtinPromptPacks = useMemo(
    () => promptPacks.filter((p) => p.builtin),
    [promptPacks],
  );
  const customPromptPacks = useMemo(
    () => promptPacks.filter((p) => !p.builtin),
    [promptPacks],
  );
  const recommendedPackName = useMemo(() => {
    const matched = promptPacks.find(
      (p) => p.key === recommendedStyleKey || p.id === recommendedStyleKey,
    );
    return (matched?.name || recommendedStyleKey).replace(/^PM｜/, '').trim();
  }, [promptPacks, recommendedStyleKey]);
  const normalizedPromptPackValue = useMemo(() => {
    if (!promptPackId || promptPackId === 'auto') return 'auto';
    const matched = promptPacks.find((p) => p.key === promptPackId || p.id === promptPackId);
    return matched ? matched.key : 'auto';
  }, [promptPackId, promptPacks]);

  const trimmedSlashHead = inputText.trimStart();
  const isSlashTokenActive =
    !slashDismissed &&
    trimmedSlashHead.startsWith('/') &&
    !/\s/.test(trimmedSlashHead);

  const slashSuggestions = useMemo(() => {
    if (!isSlashTokenActive) return [];
    const q = trimmedSlashHead.slice(1).toLowerCase();
    if (!q) return enabledSkills;
    return enabledSkills.filter((s) => {
      const hay = `${s.slash} ${s.name} ${s.shortLabel} ${s.description} ${s.sourceRepo || ''} ${s.triggerKeywords.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [enabledSkills, isSlashTokenActive, trimmedSlashHead]);

  useEffect(() => {
    setActiveSlashIdx(0);
  }, [trimmedSlashHead, isSlashTokenActive]);

  const toggleDrawer = (key: Exclude<ActiveDrawer, 'none'>) => {
    setActiveDrawer((prev) => (prev === key ? 'none' : key));
  };

  const addImageFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) return;
    const availableSlots = Math.max(0, 4 - pendingAttachments.length);
    if (availableSlots === 0) {
      toast.warning('单条消息最多附带 4 张图片');
      return;
    }
    const picked = list.slice(0, availableSlots);
    const compressed = await Promise.all(
      picked.map((f, idx) => compressImageFileToAttachment(f, `截图_${idx + 1}.png`)),
    );
    setPendingAttachments((prev) => [...prev, ...compressed].slice(0, 4));
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void addImageFiles(imageFiles);
      toast.success(`已粘贴 ${imageFiles.length} 张图片`);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer?.files?.length) {
      void addImageFiles(e.dataTransfer.files);
    }
  };

  const handleSaveCustomStrategy = () => {
    if (!customFormName.trim()) return;
    const newId = addCustomStrategy({
      name: customFormName.trim(),
      description: customFormDesc.trim(),
      workPolicyPrompt: customFormWork.trim(),
      projectPolicyPrompt: customFormProj.trim(),
    });
    onChangeSynthesisScaleId(newId);
    setDefaultSynthesisScaleId(newId);
    setShowCustomScaleForm(false);
    setCustomFormName('');
    setCustomFormDesc('');
  };

  const handleSaveCustomSkill = () => {
    if (!newSkillName.trim() || !newSkillPrompt.trim()) return;
    addCustomAgentSkill({
      name: newSkillName.trim(),
      shortLabel: newSkillName.trim().slice(0, 8),
      slash: newSkillSlash.trim() || `/${newSkillName.trim().slice(0, 10)}`,
      icon: '⚡',
      description: newSkillDesc.trim() || '自定义简历定制技能',
      executionPolicy: newSkillPolicy,
      targetScopes: ['all'],
      triggerKeywords: newSkillKeywords
        .split(/[、，,\s]+/)
        .map((k) => k.trim())
        .filter(Boolean),
      systemPrompt: newSkillPrompt.trim(),
    });
    setNewSkillName('');
    setNewSkillSlash('');
    setNewSkillDesc('');
    setNewSkillPrompt('');
    setNewSkillKeywords('');
  };

  const canSendImagesNow = pendingAttachments.length === 0 || visionCheck.supported || forceSendVision;

  const handleSubmit = async () => {
    const trimmed = inputText.trim();
    if ((!trimmed && pendingAttachments.length === 0) || isBusy) return;
    if (pendingAttachments.length > 0 && !visionCheck.supported && !forceSendVision) {
      toast.warning(visionCheck.reason);
      return;
    }
    const skillId = selectedSkillId || undefined;
    const sentImages = [...pendingAttachments];
    const sentQuote = quotedTarget ?? undefined;
    const messageToSend =
      trimmed ||
      (sentQuote ? '请帮我精简并优化这段内容' : '请结合我发送的图片内容帮我分析并给出建议');

    setInputText('');
    setSelectedSkillId(null);
    setPendingAttachments([]);
    setIsNearBottom(true);

    const ok = await onSendAgentMessage(messageToSend, {
      ...(skillId ? { skillId } : {}),
      ...(sentImages.length > 0 ? { attachments: sentImages } : {}),
      ...(sentQuote ? { quotedTarget: sentQuote } : {}),
      ...(activeThreadId ? { threadId: activeThreadId } : {}),
    });

    if (ok === false) {
      setInputText((curr) => (curr.trim() ? curr : trimmed));
      if (sentImages.length > 0) {
        setPendingAttachments((curr) => (curr.length > 0 ? curr : sentImages));
      }
      if (skillId) {
        setSelectedSkillId((curr) => curr ?? skillId);
      }
    } else if (sentQuote) {
      onClearQuotedTarget?.();
    }
  };

  const selectSlashSkill = (skill: AgentSkillDefinition) => {
    setSelectedSkillId(skill.id);
    setInputText(`${skill.slash} `);
    setSlashDismissed(true);
    inputRef.current?.focus();
  };

  const selectedSkillObj = selectedSkillId
    ? enabledSkills.find((s) => s.id === selectedSkillId) ?? null
    : null;

  const commitRenameThread = (threadId: string) => {
    const trimmed = editingThreadTitle.trim();
    setEditingThreadId(null);
    if (!trimmed) return;
    void onRenameThread(threadId, trimmed);
  };

  return (
    <aside className="relative flex h-[640px] w-full min-h-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:h-full">
      {/* Left Multi-Conversation Thread Sidebar */}
      {sidebarOpen && (
        <>
          <div
            style={{ width: `${threadSidebarPx}px` }}
            className="flex shrink-0 flex-col bg-muted/20 text-xs"
          >
          <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border px-2.5 py-2">
            <span className="truncate font-semibold text-foreground">历史对话</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isBusy || threadBusy}
              onClick={() => void onCreateThread()}
              className="h-6 px-1.5 text-[11px]"
              title="新建一个独立对话（共享当前简历与修改记录）"
            >
              <MessageSquarePlus className="mr-0.5 h-3 w-3" />
              新对话
            </Button>
          </div>

          <div className="cw-scroll flex-1 min-h-0 space-y-1 overflow-y-auto p-1.5">
            {threads.length === 0 ? (
              <div className="rounded-md border border-dashed border-border p-2.5 text-[11px] leading-4 text-muted-foreground">
                默认主对话。发消息或点上方「新对话」可按主题拆分多个对话。
              </div>
            ) : (
              threads.map((th) => {
                const isActive = th.id === activeThreadId;
                const isEditing = editingThreadId === th.id;
                return (
                  <div
                    key={th.id}
                    className={`group rounded-lg border px-2 py-1.5 transition ${
                      isActive
                        ? 'border-brand/60 bg-brand/10 text-foreground shadow-2xs'
                        : 'border-transparent hover:border-border hover:bg-background/80 text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {isEditing ? (
                      <input
                        autoFocus
                        type="text"
                        value={editingThreadTitle}
                        onChange={(e) => setEditingThreadTitle(e.target.value)}
                        onBlur={() => commitRenameThread(th.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRenameThread(th.id);
                          if (e.key === 'Escape') setEditingThreadId(null);
                        }}
                        className="w-full rounded border border-brand bg-background px-1.5 py-0.5 text-[11px] text-foreground outline-none"
                      />
                    ) : (
                      <div className="flex items-start justify-between gap-1">
                        <button
                          type="button"
                          disabled={isBusy || threadBusy}
                          onClick={() => {
                            if (!isActive) void onSwitchThread(th.id);
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-medium text-[11px] text-foreground">
                            {th.title}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                            <span>{th.messages.length} 条消息</span>
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                          <button
                            type="button"
                            disabled={isBusy || threadBusy}
                            onClick={() => {
                              setEditingThreadId(th.id);
                              setEditingThreadTitle(th.title);
                            }}
                            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            title="重命名对话"
                          >
                            <Pencil className="h-2.5 w-2.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || threadBusy}
                            onClick={() => void onDeleteThread(th.id)}
                            className="rounded p-0.5 text-muted-foreground hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                            title="删除此对话"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="shrink-0 border-t border-border px-2.5 py-1.5 text-[10px] text-muted-foreground">
            共 {Math.max(1, threads.length)} 个对话 · 共享当前简历
          </div>
        </div>
        <ResizableSplitHandle
          orientation="vertical"
          ariaLabel="调节历史对话侧栏宽度"
          title="左右拖拽调节历史对话侧栏宽度 · 双击恢复默认"
          className="border-x border-border/70 bg-muted/20"
          onDragDelta={(delta) =>
            setThreadSidebarPx((prev) => {
              const next = clampThreadSidebarPx(prev + delta);
              threadSidebarPxRef.current = next;
              return next;
            })
          }
          onDragEnd={() => saveStudioLayoutPrefs({ threadSidebarPx: threadSidebarPxRef.current })}
          onReset={() => {
            const def = DEFAULT_STUDIO_LAYOUT.threadSidebarPx;
            setThreadSidebarPx(def);
            threadSidebarPxRef.current = def;
            saveStudioLayoutPrefs({ threadSidebarPx: def });
          }}
          onStep={(dir) => {
            const next = clampThreadSidebarPx(threadSidebarPxRef.current + dir * 16);
            setThreadSidebarPx(next);
            threadSidebarPxRef.current = next;
            saveStudioLayoutPrefs({ threadSidebarPx: next });
          }}
        />
        </>
      )}

      {/* Main Chat Column */}
      <div className="flex min-w-0 flex-1 flex-col min-h-0 overflow-hidden">
        {/* Compact Top Bar: Sidebar Toggle + Scales + 4 Drawers */}
        <div className="shrink-0 space-y-2 border-b border-border px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:text-foreground"
                title={sidebarOpen ? '收起历史对话侧栏' : '展开历史对话侧栏'}
              >
                {sidebarOpen ? (
                  <PanelLeftClose className="h-3.5 w-3.5" />
                ) : (
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                )}
              </button>
              <Bot className="h-4 w-4 shrink-0 text-brand" />
              <span className="truncate text-xs font-semibold text-foreground">
                {activeThread?.title || 'AI 简历定制 Agent'}
              </span>
              <span className="hidden items-center gap-0.5 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-800 sm:inline-flex dark:bg-indigo-950/60 dark:text-indigo-200">
                <Lock className="h-2.5 w-2.5" />
                硬锚锁死
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {!sidebarOpen && (
                <button
                  type="button"
                  disabled={isBusy || threadBusy}
                  onClick={() => void onCreateThread()}
                  className="inline-flex items-center gap-0.5 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-foreground hover:bg-muted"
                >
                  <MessageSquarePlus className="h-2.5 w-2.5" />
                  新对话
                </button>
              )}
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
                <Database className="h-2.5 w-2.5 text-emerald-600" />
                RAG 就绪
              </span>
            </div>
          </div>

          {/* Segmented Scale Controls */}
          <div className="flex flex-wrap items-center gap-1">
            {allStrategies.map((st) => {
              const isSelected = activeStrategy.id === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    onChangeSynthesisScaleId(st.id);
                    setDefaultSynthesisScaleId(st.id);
                  }}
                  title={st.description}
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                    isSelected
                      ? 'border-brand bg-brand text-brand-foreground shadow-xs'
                      : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                  }`}
                >
                  {st.name.replace('（推荐）', '')}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShowCustomScaleForm((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              title="新增自定义拼接尺度"
            >
              <SlidersHorizontal className="h-3 w-3" />
              自定义
            </button>
          </div>

          {/* Per-Job PM Writing Style Selector */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="shrink-0 text-[10px] font-medium text-muted-foreground">PM 文风</span>
            <select
              value={normalizedPromptPackValue}
              disabled={isBusy || !onChangePromptPackId}
              onChange={(e) => onChangePromptPackId?.(e.target.value)}
              aria-label="选择当前岗位 PM 文风"
              title={`当前文风推荐依据：${recommendedStyle.reason}`}
              className="h-6 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground outline-none focus:border-brand"
            >
              <option value="auto">✨ 自动按JD（{recommendedPackName}）</option>
              {builtinPromptPacks.length > 0 && (
                <optgroup label="6 套内置 PM 文风">
                  {builtinPromptPacks.map((pack) => (
                    <option key={pack.id} value={pack.key}>
                      {pack.name.replace(/^PM｜/, '')}
                      {pack.key === recommendedStyleKey ? '（JD 推荐）' : ''}
                    </option>
                  ))}
                </optgroup>
              )}
              {customPromptPacks.length > 0 && (
                <optgroup label="自定义提示词包">
                  {customPromptPacks.map((pack) => (
                    <option key={pack.id} value={pack.key}>
                      {pack.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          {scaleChangedPendingRecompose && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/90 px-2.5 py-1.5 text-[11px] text-amber-950 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200">
              <span>
                已选中新尺度 <strong>【{activeStrategy.name.replace('（推荐）', '')}】</strong>
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  disabled={isBusy}
                  onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                  className="h-6 bg-brand px-2 text-[11px] text-brand-foreground hover:bg-brand-hover"
                >
                  <Sparkles className="mr-1 h-3 w-3" />
                  立即重排整份
                </Button>
                {onDismissScalePrompt && (
                  <button
                    type="button"
                    onClick={onDismissScalePrompt}
                    className="text-muted-foreground hover:text-foreground"
                    title="关闭提示"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {showCustomScaleForm && (
            <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">新增自定义拼接尺度</span>
                {customStrategies.length > 0 && (
                  <span className="text-[11px] text-muted-foreground">
                    已保存 {customStrategies.length} 个
                  </span>
                )}
              </div>
              <input
                type="text"
                value={customFormName}
                onChange={(e) => setCustomFormName(e.target.value)}
                placeholder="尺度名称（如：AI中台项目精讲）"
                className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
              />
              <input
                type="text"
                value={customFormDesc}
                onChange={(e) => setCustomFormDesc(e.target.value)}
                placeholder="适用场景说明（可选）"
                className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
              />
              <textarea
                rows={2}
                value={customFormWork}
                onChange={(e) => setCustomFormWork(e.target.value)}
                placeholder="工作经历撰写边界指令"
                className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
              />
              <textarea
                rows={2}
                value={customFormProj}
                onChange={(e) => setCustomFormProj(e.target.value)}
                placeholder="项目经历拼接边界指令"
                className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
              />
              {customStrategies.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {customStrategies.map((cs) => (
                    <span
                      key={cs.id}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px]"
                    >
                      {cs.name}
                      <button
                        type="button"
                        onClick={() => removeCustomStrategy(cs.id)}
                        className="text-rose-600 hover:text-rose-700"
                        title="删除策略"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex justify-end gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => setShowCustomScaleForm(false)}>
                  取消
                </Button>
                <Button size="xs" disabled={!customFormName.trim()} onClick={handleSaveCustomStrategy}>
                  <Plus className="mr-1 h-3 w-3" />
                  保存并启用
                </Button>
              </div>
            </div>
          )}

          {/* 3 Plain-Language Drawers + Original JD */}
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => toggleDrawer('materials_provenance')}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                activeDrawer === 'materials_provenance'
                  ? 'border-brand bg-brand/10 text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              <Layers className="h-3 w-3" />
              资料与出处 ({selectedMaterials.length}
              {pinnedMaterialIds.length > 0 ? `·锁${pinnedMaterialIds.length}` : ''})
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('metrics')}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                activeDrawer === 'metrics'
                  ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                  : metricsToVerify.length > 0
                    ? 'border-amber-300 bg-amber-50/70 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              <AlertTriangle className="h-3 w-3" />
              待核数据 ({metricsToVerify.length})
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('snapshots')}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                activeDrawer === 'snapshots'
                  ? 'border-brand bg-brand/10 text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              <History className="h-3 w-3" />
              版本撤回 ({snapshots.length})
            </button>

            {job && (
              <button
                type="button"
                onClick={() => toggleDrawer('jd')}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                  activeDrawer === 'jd'
                    ? 'border-brand bg-brand/10 text-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                <FileText className="h-3 w-3" />
                岗位JD
              </button>
            )}
          </div>
        </div>

        {/* Bounded Collapsible & Resizable Active Drawer Panel */}
        {activeDrawer !== 'none' && (
          <>
            <div
              style={{ height: `${drawerHeightPx}px` }}
              className="cw-scroll shrink-0 space-y-2 overflow-y-auto bg-muted/20 p-3 text-xs"
            >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                {activeDrawer === 'materials_provenance'
                  ? '参考资料与经历出处'
                  : activeDrawer === 'metrics'
                    ? `AI 估算参考数值待核（${metricsToVerify.length} 项）`
                    : activeDrawer === 'snapshots'
                      ? `历史修改记录（最近 ${snapshots.length} 版）`
                      : `${job?.company ?? ''} · ${job?.title ?? '岗位 JD'}`}
              </span>
              <button
                type="button"
                onClick={() => setActiveDrawer('none')}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                title="收起抽屉"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {activeDrawer === 'materials_provenance' && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setMatSubTab('provenance')}
                      className={`rounded px-2 py-0.5 font-medium ${
                        matSubTab === 'provenance'
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      每段经历出处 ({provenance.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setMatSubTab('sources')}
                      className={`rounded px-2 py-0.5 font-medium ${
                        matSubTab === 'sources'
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      参考资料与必用勾选 ({allMaterials.length})
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {pinnedMaterialIds.length > 0 && (
                      <Button size="xs" variant="ghost" onClick={() => onChangePinnedMaterialIds([])}>
                        清空必用
                      </Button>
                    )}
                    <Button
                      size="xs"
                      disabled={isBusy}
                      onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                      className="bg-brand text-brand-foreground hover:bg-brand-hover"
                    >
                      <Sparkles className="mr-1 h-3 w-3" />
                      {pinnedMaterialIds.length > 0 ? '按必用重排' : '重检排稿'}
                    </Button>
                  </div>
                </div>

                {matSubTab === 'provenance' ? (
                  <div className="space-y-2">
                    {provenance.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">
                        生成首版简历后，这里会列出每段经历参考的资料。
                      </p>
                    ) : (
                      provenance.map((p) => (
                        <div key={p.id} className="space-y-1 rounded-lg border border-border bg-background p-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-foreground">
                              {p.section} · {p.heading}
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setActiveDrawer('none');
                                void onSendAgentMessage(
                                  `请详细说明「${p.heading}」这段参考了哪几篇资料、为什么这样写？`,
                                  activeThreadId ? { threadId: activeThreadId } : undefined,
                                );
                              }}
                              className="text-[11px] font-medium text-brand hover:underline"
                            >
                              追问这段 →
                            </button>
                          </div>
                          {p.masterBasis && (
                            <div className="text-[11px] text-muted-foreground">底稿依据：{p.masterBasis}</div>
                          )}
                          {p.materialRefs.map((ref) => (
                            <div key={ref.id} className="text-[11px] text-foreground/90">
                              • 《{ref.title}》：{ref.borrowedPoints}
                            </div>
                          ))}
                          <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                            写作原因：{p.rationale}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selectedMaterials.length > 0 && (
                      <div className="space-y-1">
                        {selectedMaterials.map((m) => {
                          const badge =
                            MATERIAL_ROLE_BADGE[m.positioning as keyof typeof MATERIAL_ROLE_BADGE] ??
                            MATERIAL_ROLE_BADGE.unassigned;
                          return (
                            <div
                              key={m.id}
                              className="rounded-md border border-border/70 bg-background px-2 py-1"
                            >
                              <div className="flex items-center gap-1.5">
                                <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}>
                                  {badge.icon} {badge.shortLabel}
                                </span>
                                <span className="truncate font-medium text-foreground">{m.title}</span>
                              </div>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">{m.usageNote}</p>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="space-y-1.5 border-t border-border/60 pt-2">
                      <div className="flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1">
                        <Search className="h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          type="text"
                          value={matSearch}
                          onChange={(e) => setMatSearch(e.target.value)}
                          placeholder="搜全库资料并勾选「必须用上」…"
                          className="w-full bg-transparent text-xs outline-none"
                        />
                      </div>
                      <div className="space-y-1 rounded-md border border-border bg-background p-1.5">
                        {filteredMaterials.length === 0 ? (
                          <div className="py-3 text-center text-[11px] text-muted-foreground">
                            暂无匹配的个人资料
                          </div>
                        ) : (
                          filteredMaterials.map((m) => {
                            const pinned = pinnedMaterialIds.includes(m.id);
                            const badge = MATERIAL_ROLE_BADGE[m.positioning] ?? MATERIAL_ROLE_BADGE.unassigned;
                            return (
                              <label
                                key={m.id}
                                className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 hover:bg-muted/50"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={pinned}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        onChangePinnedMaterialIds(
                                          Array.from(new Set([...pinnedMaterialIds, m.id])).slice(0, 8),
                                        );
                                      } else {
                                        onChangePinnedMaterialIds(
                                          pinnedMaterialIds.filter((id) => id !== m.id),
                                        );
                                      }
                                    }}
                                  />
                                  <span className="truncate text-foreground">{m.title}</span>
                                </div>
                                <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}>
                                  {badge.icon}
                                </span>
                              </label>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeDrawer === 'metrics' && (
              <div className="space-y-2">
                {metricsToVerify.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">当前版本暂未产生待核对估值指标。</p>
                ) : (
                  metricsToVerify.map((m) => (
                    <div key={m.id} className="rounded-lg border border-amber-200 bg-background p-2">
                      <div className="flex items-center justify-between font-medium text-foreground">
                        <span>
                          {m.section} · {m.label}
                        </span>
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                          {m.sourceType === 'from_material' ? '源自资料' : 'AI估算参考'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                        数值：{m.metricText}
                      </div>
                      <div className="text-[11px] text-muted-foreground">{m.context}</div>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeDrawer === 'snapshots' && (
              <div className="space-y-1.5">
                {snapshots.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">暂无历史版本，生成或修改简历后会自动存档。</p>
                ) : (
                  [...snapshots].reverse().map((snap) => {
                    const isCurrent = snap.id === activeSnapshotId;
                    return (
                      <div
                        key={snap.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                          isCurrent ? 'border-brand/60 bg-brand/5' : 'border-border bg-background'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium text-foreground">
                            <span className="truncate">{snap.label}</span>
                            {isCurrent && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                                当前生效
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {snap.changedScopes.join(' · ')}
                          </div>
                        </div>
                        {!isCurrent && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={Boolean(rollingBackId) || isBusy}
                            onClick={() => onRollbackSnapshot(snap.id)}
                          >
                            {rollingBackId === snap.id ? (
                              <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="mr-1 h-3 w-3" />
                            )}
                            退回
                          </Button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {activeDrawer === 'jd' && job && (
              <pre className="whitespace-pre-wrap font-sans text-xs leading-5 text-foreground/90">
                {job.jd}
              </pre>
            )}
          </div>
          <ResizableSplitHandle
            orientation="horizontal"
            ariaLabel="调节资料与出处抽屉高度"
            title="上下拖拽调节上方抽屉展开高度 · 双击恢复默认"
            className="border-y border-border bg-muted/15"
            onDragDelta={(delta) =>
              setDrawerHeightPx((prev) => {
                const next = clampDrawerHeightPx(prev + delta);
                drawerHeightPxRef.current = next;
                return next;
              })
            }
            onDragEnd={() => saveStudioLayoutPrefs({ drawerHeightPx: drawerHeightPxRef.current })}
            onReset={() => {
              const def = DEFAULT_STUDIO_LAYOUT.drawerHeightPx;
              setDrawerHeightPx(def);
              drawerHeightPxRef.current = def;
              saveStudioLayoutPrefs({ drawerHeightPx: def });
            }}
            onStep={(dir) => {
              const next = clampDrawerHeightPx(drawerHeightPxRef.current + dir * 24);
              setDrawerHeightPx(next);
              drawerHeightPxRef.current = next;
              saveStudioLayoutPrefs({ drawerHeightPx: next });
            }}
          />
          </>
        )}

        {/* Independent Conversation Stream Container */}
        <div className="relative flex-1 min-h-0">
          <div
            ref={chatScrollRef}
            onScroll={handleChatScroll}
            className="cw-scroll h-full space-y-3 overflow-y-auto p-3"
          >
            {messages.length === 0 && !pendingUserMessage && !isBusy && (
              <div className="space-y-2.5 rounded-xl border border-dashed border-border bg-muted/20 p-3.5 text-xs">
                <div className="font-semibold text-foreground">
                  {threads.length > 1
                    ? `在「${activeThread?.title || '新对话'}」中继续追问、贴图或定向微调`
                    : `先按【${activeStrategy.name}】生成初稿，再像聊天一样追问、发图或微调`}
                </div>
                <p className="leading-5 text-muted-foreground">
                  支持多对话独立讨论同一份简历；可直接粘贴或上传 JD 截图、简历排版图（视觉模型自动识图分析）；也可让 Agent 重选资料库素材或切换拼接尺度。
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                    className="bg-brand text-brand-foreground hover:bg-brand-hover"
                  >
                    <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                    {plan ? '重新按当前尺度通盘定制' : '立即让 AI 通盘定制初稿'}
                  </Button>
                </div>
              </div>
            )}

            {messages.map((msg: ResumeAgentMessage, idx) => {
              const isLatestAssistant =
                msg.role === 'assistant' && idx === messages.length - 1 && !isBusy;

              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[88%] space-y-1.5 rounded-2xl rounded-tr-sm bg-brand px-3.5 py-2.5 text-xs text-brand-foreground shadow-xs">
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {msg.attachments.map((img) => (
                            <button
                              key={img.id}
                              type="button"
                              onClick={() => setLightboxImage(img)}
                              className="group relative overflow-hidden rounded-md border border-white/25 bg-black/10"
                              title={`点击查看大图：${img.name}`}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={img.dataUrl}
                                alt={img.name}
                                className="h-16 w-20 object-cover transition group-hover:scale-105"
                              />
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.quotedTarget && (
                        <div className="rounded border border-white/25 bg-black/15 px-2 py-1 text-[10px]">
                          💬 引用：{msg.quotedTarget.groupLabel}
                          {msg.quotedTarget.bulletIndex !== undefined
                            ? ` #${msg.quotedTarget.bulletIndex + 1}`
                            : ''}
                          <div className="mt-0.5 line-clamp-2 opacity-90">{msg.quotedTarget.text}</div>
                        </div>
                      )}
                      <div className="whitespace-pre-wrap leading-5">{msg.content}</div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="space-y-2">
                  <div className="rounded-2xl rounded-tl-sm border border-border bg-background p-3 text-xs shadow-xs">
                    {(msg.detectedIntent ||
                      msg.executionTier ||
                      typeof msg.ragHitsCount === 'number') && (
                      <div className="mb-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                        {msg.executionTier && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
                            {msg.executionTier === 'tier0_deterministic'
                              ? '⚡ 秒切 · 0轮'
                              : msg.executionTier === 'tier1_direct_stream'
                                ? '🚀 1轮直出'
                                : msg.executionTier === 'tier2_bounded_agent'
                                  ? '🧠 2轮精修'
                                  : '🔬 深度多步'}
                          </span>
                        )}
                        {msg.detectedIntent && (
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                              msg.detectedIntent.policy === 'never_mutate'
                                ? 'bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-300'
                                : msg.detectedIntent.policy === 'propose_with_confirm_button'
                                  ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                                  : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                            }`}
                          >
                            🎯 {msg.detectedIntent.label}
                          </span>
                        )}
                        {msg.detectedIntent?.matchedSkillName && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                            <Zap className="h-2.5 w-2.5" />
                            {msg.detectedIntent.matchedSkillName}
                          </span>
                        )}
                        {typeof msg.ragHitsCount === 'number' && msg.ragHitsCount > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 font-medium text-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                            🔎 切片 ×{msg.ragHitsCount}
                          </span>
                        )}
                        {msg.settingsChanged && msg.settingsChanged.length > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2 py-0.5 font-medium text-purple-800 dark:bg-purple-950/60 dark:text-purple-200">
                            ⚙️ {msg.settingsChanged.join(' · ')}
                          </span>
                        )}
                      </div>
                    )}

                    {((msg.toolTraces && msg.toolTraces.length > 0) ||
                      msg.thinkingSummary ||
                      msg.telemetry) && (
                      <details className="mb-2 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1 text-[11px]">
                        <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                          {msg.toolTraces && msg.toolTraces.length > 0
                            ? `🔍 执行过程（${msg.toolTraces.map((t) => t.summary).join(' → ')}）`
                            : '🧠 思考过程与模型花费'}
                          {msg.telemetry
                            ? ` · ${(msg.telemetry.inputTokens + msg.telemetry.outputTokens).toLocaleString('zh-CN')} tok · ${formatCostCny(msg.telemetry.estimatedCostCny)}`
                            : ''}
                        </summary>
                        <div className="mt-1.5 space-y-1 border-t border-border/50 pt-1.5">
                          {msg.toolTraces?.map((t, tIdx) => (
                            <div key={tIdx} className="text-[11px] text-foreground/85">
                              • <span className="font-medium">{t.summary}</span>
                              {t.detail ? ` — ${t.detail}` : ''}
                            </div>
                          ))}
                          {msg.thinkingSummary && (
                            <pre className="cw-scroll max-h-36 overflow-y-auto whitespace-pre-wrap rounded bg-muted/60 p-2 font-sans text-[11px] leading-4 text-muted-foreground">
                              {msg.thinkingSummary}
                            </pre>
                          )}
                        </div>
                      </details>
                    )}

                    <div className="prose prose-xs dark:prose-invert max-w-none leading-6 [&_li]:my-0.5 [&_p]:my-1 [&_ul]:my-1">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                    </div>

                    {msg.inlineSuggestions && msg.inlineSuggestions.length > 0 && (
                      <div className="mt-2.5 space-y-2 border-t border-border/70 pt-2">
                        {msg.inlineSuggestions.map((sug) => {
                          const segs = computeTextDiffSegments(sug.before, sug.after);
                          const isLocked = lockedItems.some((l) => l.key === sug.lockKey);
                          return (
                            <div
                              key={sug.id}
                              className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                                <span className="font-semibold text-brand">
                                  {sug.groupLabel}
                                  {sug.bulletIndex !== undefined ? ` #${sug.bulletIndex + 1}` : ''} ·{' '}
                                  {sug.diffSummary}
                                </span>
                                {isLocked && (
                                  <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300">
                                    <Lock className="h-2.5 w-2.5" /> 已锁
                                  </span>
                                )}
                              </div>
                              <div className="rounded border border-border/60 bg-background p-2 text-[11px] leading-5">
                                {segs.map((seg, idx) =>
                                  seg.type === 'del' ? (
                                    <del
                                      key={idx}
                                      className="mx-0.5 rounded bg-rose-100 px-0.5 text-rose-800 line-through dark:bg-rose-950/70 dark:text-rose-200"
                                    >
                                      {seg.text}
                                    </del>
                                  ) : seg.type === 'add' ? (
                                    <ins
                                      key={idx}
                                      className="mx-0.5 rounded bg-emerald-100 px-0.5 font-medium text-emerald-900 no-underline dark:bg-emerald-950/70 dark:text-emerald-200"
                                    >
                                      {seg.text}
                                    </ins>
                                  ) : (
                                    <span key={idx}>{seg.text}</span>
                                  ),
                                )}
                              </div>
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                {onDismissInlineSuggestion && (
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => onDismissInlineSuggestion(msg.id, sug.id)}
                                    className="h-6 px-2 text-[11px] text-muted-foreground"
                                  >
                                    放弃
                                  </Button>
                                )}
                                {onAdoptInlineSuggestion && (
                                  <>
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() => onAdoptInlineSuggestion(sug, false)}
                                      className="h-6 border-emerald-400 px-2 text-[11px] text-emerald-800 dark:border-emerald-700 dark:text-emerald-200"
                                    >
                                      <Check className="mr-1 h-3 w-3" />
                                      采用
                                    </Button>
                                    <Button
                                      size="xs"
                                      onClick={() => onAdoptInlineSuggestion(sug, true)}
                                      className="h-6 bg-amber-600 px-2 text-[11px] text-white hover:bg-amber-700"
                                    >
                                      <Lock className="mr-1 h-3 w-3" />
                                      采用并锁定
                                    </Button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {msg.proposedAction && isLatestAssistant && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/70 px-2.5 py-1.5 dark:border-amber-800 dark:bg-amber-950/35">
                        <span className="text-[11px] text-amber-950 dark:text-amber-200">
                          右侧简历尚未改动，确认方向后一键应用：
                        </span>
                        <Button
                          size="xs"
                          disabled={isBusy}
                          onClick={() =>
                            void onSendAgentMessage(msg.proposedAction!.promptToExecute, {
                              skillId: msg.proposedAction!.skillId,
                              confirmProposedAction: true,
                              ...(activeThreadId ? { threadId: activeThreadId } : {}),
                            })
                          }
                          className="bg-amber-600 text-white hover:bg-amber-700"
                        >
                          {msg.proposedAction.label}
                        </Button>
                      </div>
                    )}

                    {msg.mutatedResume && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] dark:border-emerald-900 dark:bg-emerald-950/40">
                        <span className="font-medium text-emerald-900 dark:text-emerald-200">
                          ✓ 已更新：{(msg.changedScopes ?? ['目标段落']).join('、')}
                        </span>
                        {msg.previousSnapshotId && (
                          <button
                            type="button"
                            disabled={Boolean(rollingBackId) || isBusy}
                            onClick={() => onRollbackSnapshot(msg.previousSnapshotId!)}
                            className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline dark:text-emerald-200"
                          >
                            <RotateCcw className="h-3 w-3" />
                            撤回本次修改
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {isLatestAssistant && msg.followUpSuggestions && msg.followUpSuggestions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pl-1">
                      {msg.followUpSuggestions.map((s, sIdx) => (
                        <button
                          key={sIdx}
                          type="button"
                          onClick={() =>
                            void onSendAgentMessage(
                              s,
                              activeThreadId ? { threadId: activeThreadId } : undefined,
                            )
                          }
                          className="rounded-full border border-sky-200 bg-sky-50/70 px-2.5 py-0.5 text-left text-[11px] text-sky-900 transition hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Optimistic Pending / Failed User Message */}
            {pendingUserMessage && (
              <div className="space-y-1.5">
                <div className="flex justify-end">
                  <div
                    className={`max-w-[88%] space-y-1.5 rounded-2xl rounded-tr-sm px-3.5 py-2.5 text-xs shadow-xs ${
                      pendingUserMessage.status === 'error'
                        ? 'border border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100'
                        : 'bg-brand text-brand-foreground opacity-90'
                    }`}
                  >
                    {pendingUserMessage.attachments && pendingUserMessage.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {pendingUserMessage.attachments.map((img) => (
                          <button
                            key={img.id}
                            type="button"
                            onClick={() => setLightboxImage(img)}
                            className="overflow-hidden rounded-md border border-black/15"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={img.dataUrl} alt={img.name} className="h-14 w-16 object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="whitespace-pre-wrap leading-5">{pendingUserMessage.content}</div>
                    {pendingUserMessage.status === 'sending' && (
                      <div className="flex items-center justify-end gap-1 text-[10px] opacity-80">
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        <span>发送中…</span>
                      </div>
                    )}
                  </div>
                </div>

                {pendingUserMessage.status === 'error' && (
                  <div className="ml-auto max-w-[92%] space-y-2 rounded-xl border border-rose-200 bg-rose-50/80 px-3 py-2 text-[11px] text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                    <div className="flex items-start gap-1.5">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                      <span className="break-words">
                        消息发送失败，内容已保留：{pendingUserMessage.error || '请检查模型设置或网络连接'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        disabled={isBusy}
                        onClick={() => {
                          if (inputText.trim() === pendingUserMessage.content.trim()) {
                            setInputText('');
                            setSelectedSkillId(null);
                            setPendingAttachments([]);
                          }
                          void onSendAgentMessage(pendingUserMessage.content, {
                            ...(pendingUserMessage.skillId ? { skillId: pendingUserMessage.skillId } : {}),
                            ...(pendingUserMessage.confirmProposedAction
                              ? { confirmProposedAction: true }
                              : {}),
                            ...(pendingUserMessage.attachments?.length
                              ? { attachments: pendingUserMessage.attachments }
                              : {}),
                            ...(activeThreadId ? { threadId: activeThreadId } : {}),
                          });
                        }}
                        className="h-6 bg-rose-600 px-2 text-[11px] text-white hover:bg-rose-700"
                      >
                        <RotateCcw className="mr-1 h-2.5 w-2.5" />
                        重新发送
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => {
                          setInputText(pendingUserMessage.content);
                          if (pendingUserMessage.attachments?.length) {
                            setPendingAttachments(pendingUserMessage.attachments);
                          }
                          if (pendingUserMessage.skillId) {
                            setSelectedSkillId(pendingUserMessage.skillId);
                          }
                          setTimeout(() => inputRef.current?.focus(), 20);
                        }}
                        className="h-6 px-2 text-[11px]"
                      >
                        放回输入框修改
                      </Button>
                      {onDismissPendingMessage && (
                        <button
                          type="button"
                          onClick={onDismissPendingMessage}
                          className="px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          关闭提示
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Live Streaming Assistant Bubble */}
            {isBusy && (
              <div className="space-y-2">
                {liveIntent && (
                  <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-foreground">
                    <span>🎯 识别为：{liveIntent.label}</span>
                    {liveExecutionTier && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                        {liveExecutionTier === 'tier1_direct_stream'
                          ? '🚀 1轮直连'
                          : liveExecutionTier === 'tier2_bounded_agent'
                            ? '🧠 2轮精修'
                            : '🔬 深度多步'}
                      </span>
                    )}
                    {liveIntent.matchedSkillName ? ` · 技能：${liveIntent.matchedSkillName}` : ''}
                  </div>
                )}
                {liveReplyMarkdown.trim() && (
                  <div className="rounded-2xl rounded-tl-sm border border-brand/30 bg-background p-3 text-xs shadow-xs">
                    <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold text-brand">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      实时生成回复中…
                    </div>
                    <div className="prose prose-xs dark:prose-invert max-w-none leading-6 [&_li]:my-0.5 [&_p]:my-1 [&_ul]:my-1">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{liveReplyMarkdown}</ReactMarkdown>
                    </div>
                  </div>
                )}
                {liveToolTraces.length > 0 && (
                  <div className="space-y-1 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2 text-[11px] text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
                    {liveToolTraces.map((t, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                        <span>{t.summary}</span>
                      </div>
                    ))}
                  </div>
                )}
                <HolisticTelemetryPanel
                  composing={isBusy}
                  streamStage={streamStage}
                  stageMessage={stageMessage}
                  liveSectionHint={liveSectionHint}
                  elapsedMs={elapsedMs}
                  reasoningText={reasoningStream}
                  outputText={outputStream}
                  selectedMaterials={
                    streamMaterials.length > 0 ? streamMaterials : selectedMaterials
                  }
                  telemetry={liveTelemetry}
                  expanded={telemetryExpanded}
                  onToggleExpanded={() => setTelemetryExpanded((v) => !v)}
                  onStop={onStopActiveRun}
                  activeModelId={activeModelId}
                  activeBaseURL={activeBaseURL}
                  customRate={customRate}
                  onSaveCustomRate={onSaveCustomRate}
                />
              </div>
            )}
          </div>

          {/* Floating Quick Scroll-to-Top / Scroll-to-Bottom Pill */}
          {(showScrollControls || !isNearBottom) && (
            <div className="pointer-events-none absolute bottom-2 right-3 flex items-center gap-1">
              <button
                type="button"
                onClick={scrollToTop}
                className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-border bg-background/95 px-2 py-1 text-[10px] font-medium text-muted-foreground shadow-sm backdrop-blur hover:text-foreground"
                title="回到对话顶部"
              >
                <ArrowUp className="h-3 w-3" />
                顶
              </button>
              {!isNearBottom && (
                <button
                  type="button"
                  onClick={scrollToBottom}
                  className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-brand/40 bg-background/95 px-2.5 py-1 text-[10px] font-medium text-brand shadow-sm backdrop-blur hover:bg-muted"
                  title="跳到最新消息"
                >
                  <ArrowDown className="h-3 w-3" />
                  回到底部
                </button>
              )}
            </div>
          )}
        </div>

        {/* Horizontal Splitter above Bottom Composer / Dialog Input */}
        <ResizableSplitHandle
          orientation="horizontal"
          ariaLabel="调节输入框高度与对话历史区高度"
          title="向上拖拽加高输入框（同时缩短上方历史流）· 双击恢复默认"
          className="border-t border-border bg-muted/20"
          onDragDelta={(delta) =>
            setComposerTextareaPx((prev) => {
              const next = clampComposerTextareaPx(prev - delta);
              composerTextareaPxRef.current = next;
              return next;
            })
          }
          onDragEnd={() =>
            saveStudioLayoutPrefs({ composerTextareaPx: composerTextareaPxRef.current })
          }
          onReset={() => {
            const def = DEFAULT_STUDIO_LAYOUT.composerTextareaPx;
            setComposerTextareaPx(def);
            composerTextareaPxRef.current = def;
            saveStudioLayoutPrefs({ composerTextareaPx: def });
          }}
          onStep={(dir) => {
            const next = clampComposerTextareaPx(composerTextareaPxRef.current - dir * 16);
            setComposerTextareaPx(next);
            composerTextareaPxRef.current = next;
            saveStudioLayoutPrefs({ composerTextareaPx: next });
          }}
        />

        {/* Compact Bottom Composer (Slash Command Skills + Multimodal Drop/Paste + Resizable Input) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!dragActive) setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`relative shrink-0 space-y-2 p-2.5 transition-colors ${
            dragActive ? 'bg-sky-50/80 dark:bg-sky-950/30' : 'bg-muted/15'
          }`}
        >

          {/* Custom Skill Manager Panel */}
          {showSkillManager && (
            <div className="cw-scroll max-h-64 space-y-2.5 overflow-y-auto rounded-lg border border-border bg-background p-3 text-xs shadow-sm">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">Agent 技能配置（内置预设 + 自定义扩展）</span>
                <button type="button" onClick={() => setShowSkillManager(false)}>
                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              </div>
              <div className="space-y-1">
                {allSkills.map((sk) => (
                  <div
                    key={sk.id}
                    className="flex items-center justify-between gap-2 rounded border border-border/70 px-2 py-1"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 truncate font-medium">
                        <span>
                          {sk.icon} {sk.name}
                        </span>
                        <span className="text-[10px] text-muted-foreground">{sk.slash}</span>
                        {sk.sourceRepo && (
                          <span className="rounded bg-muted px-1 py-0.2 text-[9px] font-normal text-muted-foreground">
                            {sk.sourceRepo}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[10px] text-muted-foreground">{sk.description}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-1 text-[10px]">
                        <input
                          type="checkbox"
                          checked={sk.enabled !== false}
                          onChange={(e) => toggleAgentSkill(sk.id, e.target.checked)}
                        />
                        启用
                      </label>
                      {!sk.builtin && (
                        <button
                          type="button"
                          onClick={() => removeCustomAgentSkill(sk.id)}
                          className="text-rose-600 hover:text-rose-700"
                          title="删除自定义技能"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-1.5 border-t border-border pt-2">
                <div className="font-medium text-foreground">新增自定义技能</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={newSkillName}
                    onChange={(e) => setNewSkillName(e.target.value)}
                    placeholder="技能名称（如：AI商业化对齐）"
                    className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    value={newSkillSlash}
                    onChange={(e) => setNewSkillSlash(e.target.value)}
                    placeholder="快捷口令（如：/biz-align）"
                    className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={newSkillKeywords}
                    onChange={(e) => setNewSkillKeywords(e.target.value)}
                    placeholder="自动触发关键词（逗号分隔）"
                    className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                  />
                  <select
                    value={newSkillPolicy}
                    onChange={(e) =>
                      setNewSkillPolicy(e.target.value as AgentSkillDefinition['executionPolicy'])
                    }
                    className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                  >
                    <option value="mutate_allowed">可直接修改简历</option>
                    <option value="propose_first">先出建议待确认</option>
                    <option value="read_only">仅分析不改稿</option>
                  </select>
                </div>
                <input
                  type="text"
                  value={newSkillDesc}
                  onChange={(e) => setNewSkillDesc(e.target.value)}
                  placeholder="一句话用途说明"
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
                <textarea
                  rows={2}
                  value={newSkillPrompt}
                  onChange={(e) => setNewSkillPrompt(e.target.value)}
                  placeholder="给 Agent 执行该技能时的核心规则提示词"
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
                <div className="flex justify-end">
                  <Button
                    size="xs"
                    disabled={!newSkillName.trim() || !newSkillPrompt.trim()}
                    onClick={handleSaveCustomSkill}
                  >
                    <Plus className="mr-1 h-3 w-3" />
                    添加技能
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Active Selected Skill Chip */}
          {selectedSkillObj && (
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
              <span>
                {selectedSkillObj.icon} 已指定技能：{selectedSkillObj.name}
              </span>
              <button type="button" onClick={() => setSelectedSkillId(null)}>
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Side-Pane Quoted Resume Target Chip */}
          {quotedTarget && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-sky-300 bg-sky-50/80 px-2.5 py-1.5 text-[11px] text-sky-950 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  💬 引用微调：{quotedTarget.groupLabel}
                  {quotedTarget.bulletIndex !== undefined ? ` #${quotedTarget.bulletIndex + 1}` : ''}
                  <span className="ml-1.5 rounded bg-sky-200/70 px-1 py-0.2 text-[9px] font-normal dark:bg-sky-900">
                    1 轮快速对比 · 不跑全库 RAG
                  </span>
                </div>
                <div className="mt-0.5 line-clamp-2 text-[10px] opacity-85">{quotedTarget.text}</div>
              </div>
              {onClearQuotedTarget && (
                <button
                  type="button"
                  onClick={onClearQuotedTarget}
                  className="shrink-0 rounded p-0.5 text-sky-700 hover:bg-sky-200/60 dark:text-sky-300"
                  title="取消引用"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Multimodal Image Attachments Preview & Vision Capability Guard */}
          {pendingAttachments.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-border bg-background p-2">
              <div className="flex flex-wrap gap-1.5">
                {pendingAttachments.map((img) => (
                  <div
                    key={img.id}
                    className="group relative overflow-hidden rounded-md border border-border bg-muted/40"
                  >
                    <button
                      type="button"
                      onClick={() => setLightboxImage(img)}
                      title={`点击预览：${img.name}`}
                      className="block"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.dataUrl} alt={img.name} className="h-14 w-16 object-cover" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((item) => item.id !== img.id))
                      }
                      className="absolute right-0.5 top-0.5 rounded-full bg-black/70 p-0.5 text-white hover:bg-black"
                      title="移除此图片"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
              {!visionCheck.supported && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-amber-300 bg-amber-50/80 px-2 py-1 text-[10px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  <span>⚠️ {visionCheck.reason}</span>
                  <label className="inline-flex cursor-pointer items-center gap-1 font-semibold">
                    <input
                      type="checkbox"
                      checked={forceSendVision}
                      onChange={(e) => setForceSendVision(e.target.checked)}
                    />
                    仍尝试发送
                  </label>
                </div>
              )}
            </div>
          )}

          {/* Floating Slash Command Skill Palette (Triggered by typing /) */}
          {isSlashTokenActive && !isBusy && (
            <div className="cw-scroll max-h-60 overflow-y-auto rounded-lg border border-border bg-background p-1.5 shadow-lg">
              <div className="mb-1 flex items-center justify-between gap-2 border-b border-border/70 px-1.5 pb-1 text-[10px] text-muted-foreground">
                <span>GitHub 开源简历技能 · ↑↓ 选择 · Enter 插入 · Esc 关闭</span>
                <button
                  type="button"
                  onClick={() => {
                    setShowSkillManager((v) => !v);
                    setSlashDismissed(true);
                  }}
                  className="inline-flex items-center gap-0.5 font-medium text-brand hover:underline"
                >
                  <Settings2 className="h-2.5 w-2.5" />
                  管理/新建技能
                </button>
              </div>
              {slashSuggestions.length === 0 ? (
                <div className="px-2 py-2 text-[11px] text-muted-foreground">
                  未匹配到技能，可直接删除 `/` 提问或点击右上角「管理/新建技能」。
                </div>
              ) : (
                <div className="space-y-0.5">
                  {slashSuggestions.map((sk, idx) => {
                    const isActive = idx === Math.min(activeSlashIdx, slashSuggestions.length - 1);
                    const policyLabel =
                      sk.executionPolicy === 'read_only'
                        ? '只读分析'
                        : sk.executionPolicy === 'propose_first'
                          ? '先出建议'
                          : '直改简历';
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        onMouseEnter={() => setActiveSlashIdx(idx)}
                        onClick={() => selectSlashSkill(sk)}
                        className={`flex w-full flex-col gap-0.5 rounded px-2 py-1.5 text-left text-xs transition ${
                          isActive ? 'bg-brand/10 ring-1 ring-brand/30' : 'hover:bg-muted'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="truncate font-medium text-foreground">
                            {sk.icon}{' '}
                            <code className="rounded bg-muted px-1 py-0.2 text-[11px] font-semibold text-foreground">
                              {sk.slash}
                            </code>{' '}
                            {sk.name}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            {sk.sourceRepo && (
                              <span className="hidden max-w-[165px] truncate rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground sm:inline">
                                {sk.sourceRepo}
                              </span>
                            )}
                            <span className="rounded border border-border px-1 py-0.5 text-[9px] text-muted-foreground">
                              {policyLabel}
                            </span>
                          </div>
                        </div>
                        <span className="truncate text-[10px] text-muted-foreground">
                          {sk.description}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void addImageFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />

          <textarea
            ref={inputRef}
            value={inputText}
            onChange={(e) => {
              setInputText(e.target.value);
              setSlashDismissed(false);
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (isSlashTokenActive && slashSuggestions.length > 0 && !isBusy) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveSlashIdx((prev) => (prev + 1) % slashSuggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveSlashIdx(
                    (prev) => (prev - 1 + slashSuggestions.length) % slashSuggestions.length,
                  );
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
                if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                  e.preventDefault();
                  const picked =
                    slashSuggestions[Math.min(activeSlashIdx, slashSuggestions.length - 1)];
                  if (picked) {
                    selectSlashSkill(picked);
                  }
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            style={{ height: `${composerTextareaPx}px` }}
            placeholder={
              dragActive
                ? '松开即可添加图片…'
                : '输入问题或指令，键入 / 查看全部 GitHub 开源技能，或 Ctrl+V 粘贴 JD/简历截图…'
            }
            className="cw-scroll w-full resize-none rounded-lg border border-border bg-background p-2 text-xs text-foreground outline-none focus:border-brand"
          />

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
                title={
                  visionCheck.supported
                    ? `上传/粘贴图片（当前 ${resolvedModelId || '模型'} 支持看图）`
                    : visionCheck.reason
                }
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] transition ${
                  visionCheck.supported
                    ? 'border-border bg-background text-foreground hover:bg-muted'
                    : 'border-amber-300 bg-amber-50/70 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                }`}
              >
                <ImagePlus className="h-3 w-3" />
                发图{pendingAttachments.length > 0 ? `(${pendingAttachments.length})` : ''}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void onSendAgentMessage(
                    '请说明这一版工作与项目经历分别参考了哪些资料、为什么这么拼？',
                    activeThreadId ? { threadId: activeThreadId } : undefined,
                  )
                }
                className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              >
                问出处
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void onSendAgentMessage('/ats-audit 帮我对比 JD 做一次 ATS 关键词体检和短板诊断', {
                    skillId: 'ats-audit',
                    ...(activeThreadId ? { threadId: activeThreadId } : {}),
                  })
                }
                className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              >
                🎯 ATS体检
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {isBusy ? (
                <Button size="xs" variant="destructive" onClick={onStopActiveRun}>
                  <Square className="mr-1 h-3 w-3" />
                  停止生成
                </Button>
              ) : (
                <Button
                  size="xs"
                  disabled={(!inputText.trim() && pendingAttachments.length === 0) || !canSendImagesNow}
                  onClick={() => void handleSubmit()}
                  className="bg-brand text-brand-foreground hover:bg-brand-hover"
                >
                  <Send className="mr-1 h-3 w-3" />
                  发送
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Image Lightbox Preview */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[90vh] max-w-[90vw] rounded-xl border border-border bg-card p-2 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              className="absolute right-3 top-3 rounded-full bg-black/70 p-1.5 text-white hover:bg-black"
              title="关闭大图"
            >
              <X className="h-4 w-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={lightboxImage.dataUrl}
              alt={lightboxImage.name}
              className="max-h-[82vh] max-w-[84vw] rounded-lg object-contain"
            />
            <div className="mt-1.5 text-center text-xs text-muted-foreground">{lightboxImage.name}</div>
          </div>
        </div>
      )}
    </aside>
  );
}
