'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { useTheme } from 'next-themes';
import { Settings, Cpu, Paintbrush, PenTool, Sparkles, Eye, EyeOff, Sun, Moon, Monitor, ChevronsUpDown, Check, Loader2, Plus, Pencil, Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useUIStore } from '@/stores/ui-store';
import {
  BUILTIN_PROVIDERS,
  CUSTOM_PROVIDER_TEMPLATES,
  EMBEDDING_PRESETS,
  getAIHeaders,
  useSettingsStore,
  type AIProtocol,
  type AIProvider,
  type CustomProviderDefinition,
} from '@/stores/settings-store';
import { useTourStore } from '@/stores/tour-store';
import { usePathname, useRouter } from '@/i18n/routing';
import { RERANKER_PRESETS, type RerankerMode } from '@/lib/career/optimizer/rag-reranker-presets';
import { locales, localeNames } from '@/i18n/config';
import { cn } from '@/lib/utils';
import { PromptPacksPanel } from './prompt-packs-panel';

export function SettingsDialog() {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const { theme: currentTheme, setTheme } = useTheme();
  const { activeModal, closeModal, settingsTab, setSettingsTab } = useUIStore();
  const {
    aiProvider,
    aiApiKey,
    aiBaseURL,
    aiModel,
    customProviders,
    embeddingEnabled,
    embeddingBaseURL,
    embeddingApiKey,
    embeddingModel,
    rerankerMode,
    rerankerBaseURL,
    rerankerApiKey,
    rerankerModel,
    rerankerUseChatModel,
    rerankerWindowSize,
    autoSave,
    autoSaveInterval,
    showLegacyModules,
    setAIProvider,
    setAIApiKey,
    setAIBaseURL,
    setAIModel,
    setEmbeddingConfig,
    setRerankerConfig,
    addCustomProvider,
    updateCustomProvider,
    removeCustomProvider,
    setAutoSave,
    setAutoSaveInterval,
    setShowLegacyModules,
    hydrate,
    _hydrated,
  } = useSettingsStore();

  const startTour = useTourStore((s) => s.startTour);
  const [showApiKey, setShowApiKey] = useState(false);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [customName, setCustomName] = useState('');
  const [customProtocol, setCustomProtocol] = useState<AIProtocol>('openai');
  const [customBaseURL, setCustomBaseURL] = useState('');
  const [customDefaultModel, setCustomDefaultModel] = useState('');
  const [customExtraModels, setCustomExtraModels] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [customSupportsVision, setCustomSupportsVision] = useState(false);
  const [customFormError, setCustomFormError] = useState('');
  const isOpen = activeModal === 'settings';

  // Model combobox state
  const [modelOpen, setModelOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsFetching, setModelsFetching] = useState(false);
  const [modelsFetched, setModelsFetched] = useState(false);
  const modelSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen && !_hydrated) {
      hydrate();
    }
  }, [isOpen, _hydrated, hydrate]);

  // Fetch models when combobox opens or when apiKey/baseURL changes
  const fetchModels = useCallback(async () => {
    setModelsFetching(true);
    try {
      const res = await fetch('/api/ai/models', { headers: getAIHeaders() });
      const data = await res.json();
      const ids = (data.models || []).map((m: { id: string }) => m.id);
      setFetchedModels(ids);
      setModelsFetched(true);
    } catch {
      setFetchedModels([]);
      setModelsFetched(true);
    } finally {
      setModelsFetching(false);
    }
  }, []);

  // Re-fetch models when apiKey or baseURL changes
  const prevKeyRef = useRef(aiApiKey);
  const prevUrlRef = useRef(aiBaseURL);
  useEffect(() => {
    if (prevKeyRef.current !== aiApiKey || prevUrlRef.current !== aiBaseURL) {
      prevKeyRef.current = aiApiKey;
      prevUrlRef.current = aiBaseURL;
      setModelsFetched(false);
      setFetchedModels([]);
    }
  }, [aiApiKey, aiBaseURL]);

  useEffect(() => {
    if (modelOpen && !modelsFetched && !modelsFetching) {
      fetchModels();
    }
  }, [modelOpen, modelsFetched, modelsFetching, fetchModels]);

  // Focus search input when popover opens
  useEffect(() => {
    if (modelOpen) {
      setTimeout(() => modelSearchRef.current?.focus(), 50);
    } else {
      setModelSearch('');
    }
  }, [modelOpen]);

  const activeCustom = customProviders.find((p) => p.id === aiProvider) ?? null;
  const activeBuiltin = BUILTIN_PROVIDERS.find((p) => p.id === aiProvider) ?? null;
  const candidateModels =
    fetchedModels.length > 0
      ? fetchedModels
      : activeCustom?.models.length
        ? activeCustom.models
        : activeBuiltin?.models ?? [];
  const filteredModels = candidateModels.filter((m) =>
    m.toLowerCase().includes(modelSearch.toLowerCase())
  );

  const openNewCustomForm = () => {
    setEditingCustomId(null);
    setCustomName('');
    setCustomProtocol('openai');
    setCustomBaseURL('');
    setCustomDefaultModel('');
    setCustomExtraModels('');
    setCustomApiKey('');
    setCustomSupportsVision(false);
    setCustomFormError('');
    setCustomFormOpen(true);
  };

  const openEditCustomForm = (def: CustomProviderDefinition) => {
    setEditingCustomId(def.id);
    setCustomName(def.name);
    setCustomProtocol(def.protocol);
    setCustomBaseURL(def.baseURL);
    setCustomDefaultModel(def.defaultModel);
    setCustomExtraModels(def.models.filter((m) => m !== def.defaultModel).join(', '));
    setCustomApiKey(aiProvider === def.id ? aiApiKey : '');
    setCustomSupportsVision(def.supportsVision === true);
    setCustomFormError('');
    setCustomFormOpen(true);
  };

  const submitCustomProvider = () => {
    if (!customName.trim()) {
      setCustomFormError('请填写供应商名称');
      return;
    }
    if (!customBaseURL.trim()) {
      setCustomFormError('请填写 Base URL');
      return;
    }
    if (!customDefaultModel.trim()) {
      setCustomFormError('请填写默认模型名称');
      return;
    }
    const extraList = customExtraModels
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (editingCustomId) {
      updateCustomProvider(editingCustomId, {
        name: customName,
        protocol: customProtocol,
        baseURL: customBaseURL,
        defaultModel: customDefaultModel,
        models: [customDefaultModel.trim(), ...extraList],
        supportsVision: customSupportsVision ? true : undefined,
        ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
      });
    } else {
      addCustomProvider({
        name: customName,
        protocol: customProtocol,
        baseURL: customBaseURL,
        defaultModel: customDefaultModel,
        models: extraList,
        apiKey: customApiKey,
        ...(customSupportsVision ? { supportsVision: true } : {}),
      });
    }
    setCustomFormOpen(false);
    setEditingCustomId(null);
    setCustomFormError('');
  };

  const handleLocaleChange = (newLocale: string) => {
    router.replace(pathname, { locale: newLocale });
  };

  const handleThemeChange = (theme: string) => {
    setTheme(theme);
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
      <DialogContent className="sm:max-w-[640px] p-0 gap-0">
        <DialogHeader className="px-6 pt-6 pb-0">
          <DialogTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-zinc-500" />
            {t('title')}
          </DialogTitle>
        </DialogHeader>

        <Tabs value={settingsTab} onValueChange={setSettingsTab} className="mt-4">
          <div className="px-6">
            <TabsList className="w-full">
              <TabsTrigger value="ai" className="flex-1 gap-1.5 cursor-pointer">
                <Cpu className="h-3.5 w-3.5" />
                {t('ai.title')}
              </TabsTrigger>
              <TabsTrigger value="prompts" className="flex-1 gap-1.5 cursor-pointer">
                <Sparkles className="h-3.5 w-3.5" />
                AI 提示词库
              </TabsTrigger>
              <TabsTrigger value="appearance" className="flex-1 gap-1.5 cursor-pointer">
                <Paintbrush className="h-3.5 w-3.5" />
                {t('appearance.title')}
              </TabsTrigger>
              <TabsTrigger value="editor" className="flex-1 gap-1.5 cursor-pointer">
                <PenTool className="h-3.5 w-3.5" />
                {t('editorTab.title')}
              </TabsTrigger>
            </TabsList>
          </div>

          {/* AI Configuration Tab */}
          <TabsContent value="ai" className="max-h-[72vh] overflow-y-auto px-6 pb-6 pt-4 space-y-5">
            {/* Provider */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{t('ai.provider')}</Label>
                <div className="flex items-center gap-1">
                  {activeCustom && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-7 px-2 text-xs text-zinc-600"
                        onClick={() => openEditCustomForm(activeCustom)}
                        title="编辑当前自定义供应商"
                      >
                        <Pencil className="mr-1 h-3 w-3" />
                        编辑
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-7 px-2 text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                        onClick={() => {
                          removeCustomProvider(activeCustom.id);
                          setCustomFormOpen(false);
                        }}
                        title="删除当前自定义供应商"
                      >
                        <Trash2 className="mr-1 h-3 w-3" />
                        删除
                      </Button>
                    </>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => (customFormOpen ? setCustomFormOpen(false) : openNewCustomForm())}
                  >
                    <Plus className="mr-1 h-3 w-3" />
                    添加供应商
                  </Button>
                </div>
              </div>

              <Select value={aiProvider} onValueChange={(v) => setAIProvider(v as AIProvider)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>内置预设</SelectLabel>
                    {BUILTIN_PROVIDERS.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                  {customProviders.length > 0 && (
                    <>
                      <SelectSeparator />
                      <SelectGroup>
                        <SelectLabel>自定义供应商</SelectLabel>
                        {customProviders.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}（{p.protocol === 'openai' ? 'OpenAI 兼容' : p.protocol === 'anthropic' ? 'Anthropic 兼容' : 'Gemini 兼容'}）
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </>
                  )}
                </SelectContent>
              </Select>

              {customFormOpen && (
                <div className="mt-2 space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-zinc-800 dark:text-zinc-200">
                      {editingCustomId ? '编辑自定义供应商' : '添加自定义供应商（支持任意兼容接口）'}
                    </span>
                  </div>

                  {!editingCustomId && (
                    <div className="flex flex-wrap gap-1.5">
                      {CUSTOM_PROVIDER_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.label}
                          type="button"
                          onClick={() => {
                            setCustomName(tpl.name);
                            setCustomProtocol(tpl.protocol);
                            setCustomBaseURL(tpl.baseURL);
                            setCustomDefaultModel(tpl.defaultModel);
                            setCustomExtraModels(tpl.models.filter((m) => m !== tpl.defaultModel).join(', '));
                            setCustomFormError('');
                          }}
                          className="rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11px] text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <Label className="mb-1 block text-[11px]">显示名称</Label>
                      <Input
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                        placeholder="如：硅基流动 / 本地 Ollama"
                        className="h-8 bg-white text-xs dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <Label className="mb-1 block text-[11px]">兼容协议</Label>
                      <Select value={customProtocol} onValueChange={(v) => setCustomProtocol(v as AIProtocol)}>
                        <SelectTrigger className="h-8 w-full bg-white text-xs dark:bg-zinc-950">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="openai">OpenAI 兼容 (/chat/completions)</SelectItem>
                          <SelectItem value="anthropic">Anthropic 兼容</SelectItem>
                          <SelectItem value="gemini">Gemini 兼容</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div>
                    <Label className="mb-1 block text-[11px]">Base URL</Label>
                    <Input
                      value={customBaseURL}
                      onChange={(e) => setCustomBaseURL(e.target.value)}
                      placeholder="https://api.siliconflow.cn/v1"
                      className="h-8 bg-white text-xs dark:bg-zinc-950"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <Label className="mb-1 block text-[11px]">默认模型</Label>
                      <Input
                        value={customDefaultModel}
                        onChange={(e) => setCustomDefaultModel(e.target.value)}
                        placeholder="deepseek-ai/DeepSeek-V3"
                        className="h-8 bg-white text-xs dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <Label className="mb-1 block text-[11px]">API Key（本地模型可留空）</Label>
                      <Input
                        type="password"
                        value={customApiKey}
                        onChange={(e) => setCustomApiKey(e.target.value)}
                        placeholder="sk-..."
                        className="h-8 bg-white text-xs dark:bg-zinc-950"
                      />
                    </div>
                  </div>

                  <div>
                    <Label className="mb-1 block text-[11px]">备选模型列表（逗号分隔，可选）</Label>
                    <Input
                      value={customExtraModels}
                      onChange={(e) => setCustomExtraModels(e.target.value)}
                      placeholder="Qwen/Qwen2.5-72B-Instruct, glm-4-plus"
                      className="h-8 bg-white text-xs dark:bg-zinc-950"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-700 dark:text-zinc-300">
                    <input
                      type="checkbox"
                      checked={customSupportsVision}
                      onChange={(e) => setCustomSupportsVision(e.target.checked)}
                    />
                    <span>支持图片多模态输入（勾选后强制允许发送图片；未勾选则按模型名如 gpt-4o / qwen2.5vl 自动识别）</span>
                  </label>

                  {customFormError && (
                    <div className="text-rose-600">{customFormError}</div>
                  )}

                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setCustomFormOpen(false);
                        setEditingCustomId(null);
                      }}
                    >
                      取消
                    </Button>
                    <Button type="button" size="xs" onClick={submitCustomProvider}>
                      保存并切换
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* API Key */}
            <div className="space-y-2">
              <Label>{t('ai.apiKey')}</Label>
              <div className="relative">
                <Input
                  type={showApiKey ? 'text' : 'password'}
                  value={aiApiKey}
                  onChange={(e) => setAIApiKey(e.target.value)}
                  placeholder={t('ai.apiKeyPlaceholder')}
                  className="pr-10"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 cursor-pointer"
                  onClick={() => setShowApiKey(!showApiKey)}
                >
                  {showApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </Button>
              </div>
              <p className="text-xs text-zinc-400">{t('ai.apiKeyHint')}</p>
            </div>

            {/* Base URL */}
            <div className="space-y-2">
              <Label>{t('ai.baseURL')}</Label>
              <Input
                value={aiBaseURL}
                onChange={(e) => setAIBaseURL(e.target.value)}
                placeholder={activeCustom?.baseURL || activeBuiltin?.baseURL || 'https://api.openai.com/v1'}
              />
            </div>

            {/* Model — Combobox */}
            <div className="space-y-2">
              <Label>{t('ai.model')}</Label>
              <Popover open={modelOpen} onOpenChange={setModelOpen} modal={false}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={modelOpen}
                    className="w-full justify-between cursor-pointer font-normal"
                  >
                    <span className="truncate">{aiModel || t('ai.modelPlaceholder')}</span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  {/* Search input */}
                  <div className="border-b px-3 py-2">
                    <Input
                      ref={modelSearchRef}
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder={tCommon('search')}
                      className="h-8 border-0 p-0 shadow-none focus-visible:ring-0"
                    />
                  </div>

                  {/* Model list */}
                  <div className="max-h-48 overflow-y-auto p-1" onWheel={(e) => e.stopPropagation()}>
                    {modelsFetching && (
                      <div className="flex items-center justify-center py-4 text-sm text-zinc-400">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        {tCommon('loading')}
                      </div>
                    )}

                    {!modelsFetching && filteredModels.length === 0 && modelsFetched && (
                      <div className="py-3 text-center text-xs text-zinc-400">
                        {t('ai.noModelsFound')}
                      </div>
                    )}

                    {filteredModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={cn(
                          'flex w-full cursor-pointer items-center rounded-sm px-2 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800',
                          aiModel === m && 'bg-zinc-100 dark:bg-zinc-800'
                        )}
                        onClick={() => {
                          setAIModel(m);
                          setModelOpen(false);
                        }}
                      >
                        <Check className={cn('mr-2 h-4 w-4', aiModel === m ? 'opacity-100' : 'opacity-0')} />
                        <span className="truncate">{m}</span>
                      </button>
                    ))}
                  </div>

                  {/* Manual entry */}
                  <div className="border-t px-3 py-2">
                    <Input
                      value={aiModel}
                      onChange={(e) => setAIModel(e.target.value)}
                      placeholder={t('ai.modelPlaceholder')}
                      className="h-8 text-sm"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') setModelOpen(false);
                      }}
                    />
                  </div>
                </PopoverContent>
              </Popover>
            </div>

            <Separator />

            {/* Optional Embedding Vector Enhancement for Personal Vault RAG */}
            <div className="space-y-3 rounded-lg border border-border/80 bg-muted/20 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <Label className="text-sm font-medium">
                    个人资料库 RAG 向量增强（可选）
                  </Label>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    不开启时也默认使用本地零成本分段 BM25 检索；开启后与向量混合重排（支持 DeepSeek 主模型 + 外挂硅基流动/Ollama 向量）。
                  </p>
                </div>
                <Switch
                  checked={embeddingEnabled}
                  onCheckedChange={(checked) => setEmbeddingConfig({ enabled: checked })}
                />
              </div>

              {embeddingEnabled && (
                <div className="space-y-2.5 border-t border-border/60 pt-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {EMBEDDING_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          setEmbeddingConfig({
                            baseURL: preset.baseURL,
                            model: preset.model,
                          })
                        }
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                          embeddingBaseURL === preset.baseURL && embeddingModel === preset.model
                            ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label className="text-[11px]">Embedding Base URL</Label>
                      <Input
                        value={embeddingBaseURL}
                        onChange={(e) => setEmbeddingConfig({ baseURL: e.target.value })}
                        placeholder="https://api.siliconflow.cn/v1"
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                    <div>
                      <Label className="text-[11px]">Embedding 模型</Label>
                      <Input
                        value={embeddingModel}
                        onChange={(e) => setEmbeddingConfig({ model: e.target.value })}
                        placeholder="BAAI/bge-m3"
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <Label className="text-[11px]">Embedding API Key（本地 Ollama 可留空）</Label>
                    <Input
                      type="password"
                      value={embeddingApiKey}
                      onChange={(e) => setEmbeddingConfig({ apiKey: e.target.value })}
                      placeholder="sk-..."
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* RAG Pluggable Reranker (RankLLM / Cross-Encoder / Local Structural) */}
            <div className="space-y-3 rounded-lg border border-border/80 bg-muted/20 p-3.5">
              <div className="space-y-1">
                <Label className="text-sm font-medium">
                  RAG 检索重排器（RankLLM 列表精排 / Cross-Encoder）
                </Label>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  对双路召回的候选切片做二次相关性精排，去掉伪相关噪声；支持 RankLLM 滑动窗口精排（可复用对话模型或本地 Ollama）与 Cross-Encoder。
                </p>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { value: 'local_structural', label: '本地结构精排（0ms）' },
                    { value: 'rankllm', label: 'RankLLM 列表精排' },
                    { value: 'cross_encoder', label: 'Cross-Encoder (/rerank)' },
                  ] as Array<{ value: RerankerMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setRerankerConfig({ mode: opt.value })}
                    className={cn(
                      'rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer',
                      rerankerMode === opt.value
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {rerankerMode !== 'local_structural' && (
                <div className="space-y-2.5 border-t border-border/60 pt-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {RERANKER_PRESETS.filter((p) => p.mode === rerankerMode).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        title={preset.description}
                        onClick={() =>
                          setRerankerConfig({
                            mode: preset.mode,
                            useChatModel: preset.useChatModel === true,
                            ...(preset.baseURL ? { baseURL: preset.baseURL } : {}),
                            ...(preset.model ? { model: preset.model } : {}),
                          })
                        }
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                          (preset.useChatModel && rerankerUseChatModel) ||
                            (!rerankerUseChatModel &&
                              rerankerBaseURL === preset.baseURL &&
                              rerankerModel === preset.model)
                            ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {rerankerMode === 'rankllm' && (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-xs">
                      <span>直接复用当前主对话模型作为 RankLLM（免另填 API Key）</span>
                      <Switch
                        checked={rerankerUseChatModel}
                        onCheckedChange={(checked) => setRerankerConfig({ useChatModel: checked })}
                      />
                    </div>
                  )}

                  {!(rerankerMode === 'rankllm' && rerankerUseChatModel) && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <Label className="text-[11px]">Reranker Base URL</Label>
                          <Input
                            value={rerankerBaseURL}
                            onChange={(e) => setRerankerConfig({ baseURL: e.target.value })}
                            placeholder={
                              rerankerMode === 'rankllm'
                                ? 'http://localhost:11434/v1'
                                : 'https://api.siliconflow.cn/v1'
                            }
                            className="mt-1 h-8 text-xs"
                          />
                        </div>
                        <div>
                          <Label className="text-[11px]">Reranker 模型</Label>
                          <Input
                            value={rerankerModel}
                            onChange={(e) => setRerankerConfig({ model: e.target.value })}
                            placeholder={
                              rerankerMode === 'rankllm' ? 'qwen2.5:7b' : 'BAAI/bge-reranker-v2-m3'
                            }
                            className="mt-1 h-8 text-xs"
                          />
                        </div>
                      </div>
                      <div>
                        <Label className="text-[11px]">Reranker API Key（本地 Ollama 可留空）</Label>
                        <Input
                          type="password"
                          value={rerankerApiKey}
                          onChange={(e) => setRerankerConfig({ apiKey: e.target.value })}
                          placeholder="sk-..."
                          className="mt-1 h-8 text-xs"
                        />
                      </div>
                    </>
                  )}

                  {rerankerMode === 'rankllm' && (
                    <div className="flex items-center justify-between gap-2">
                      <Label className="text-[11px]">
                        滑动窗口大小（每窗并发排序切片数，默认 12）
                      </Label>
                      <Input
                        type="number"
                        min={4}
                        max={20}
                        value={rerankerWindowSize}
                        onChange={(e) =>
                          setRerankerConfig({ windowSize: Number(e.target.value) || 12 })
                        }
                        className="h-7 w-20 text-xs"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </TabsContent>

          {/* Appearance Tab */}
          <TabsContent value="appearance" className="px-6 pb-6 pt-4 space-y-5">
            {/* Theme */}
            <div className="space-y-3">
              <Label>{t('appearance.theme')}</Label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { value: 'light', icon: Sun, label: t('appearance.themeLight') },
                  { value: 'dark', icon: Moon, label: t('appearance.themeDark') },
                  { value: 'system', icon: Monitor, label: t('appearance.themeSystem') },
                ].map(({ value, icon: Icon, label }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => handleThemeChange(value)}
                    className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border p-3 text-sm transition-all ${
                      currentTheme === value
                        ? 'border-zinc-900 bg-zinc-50 text-zinc-900 dark:border-zinc-100 dark:bg-zinc-800 dark:text-zinc-100'
                        : 'border-zinc-200 text-zinc-500 hover:border-zinc-300 hover:text-zinc-700 dark:border-zinc-700 dark:hover:border-zinc-600'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <Separator />

            {/* Language */}
            <div className="space-y-2">
              <Label>{t('appearance.language')}</Label>
              <Select value={locale} onValueChange={handleLocaleChange}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {locales.map((loc) => (
                    <SelectItem key={loc} value={loc}>
                      {localeNames[loc]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </TabsContent>

          {/* Editor Tab */}
          <TabsContent value="editor" className="px-6 pb-6 pt-4 space-y-5">
            {/* Auto Save */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>{t('editorTab.autoSave')}</Label>
                <p className="text-xs text-zinc-400">{t('editorTab.autoSaveDescription')}</p>
              </div>
              <Switch
                checked={autoSave}
                onCheckedChange={setAutoSave}
              />
            </div>

            <Separator />

            {/* Auto Save Interval */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label>{t('editorTab.autoSaveInterval')}</Label>
                <span className="text-sm text-zinc-500">
                  {(autoSaveInterval / 1000).toFixed(1)}s
                </span>
              </div>
              <Slider
                value={[autoSaveInterval]}
                onValueChange={([v]) => setAutoSaveInterval(v)}
                min={300}
                max={5000}
                step={100}
                disabled={!autoSave}
              />
              <div className="flex justify-between text-xs text-zinc-400">
                <span>0.3s</span>
                <span>5.0s</span>
              </div>
            </div>
            <Separator />

            {/* Restart Tour */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>{t('editorTab.restartTour')}</Label>
                <p className="text-xs text-zinc-400">{t('editorTab.restartTourDescription')}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="cursor-pointer"
                onClick={() => {
                  closeModal();
                  setTimeout(() => startTour('editor', 5), 300);
                }}
              >
                {t('editorTab.restartTour')}
              </Button>
            </div>

            <Separator />

            {/* Legacy Modules Toggle */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5 pr-4">
                <Label>显示扩展模块（旧工作台 / HR 招聘）</Label>
                <p className="text-xs text-zinc-400">
                  开启后在顶部导航栏显示原 JadeAI 简历工作台与招聘模块，默认隐藏以保持专注
                </p>
              </div>
              <Switch
                checked={showLegacyModules}
                onCheckedChange={setShowLegacyModules}
              />
            </div>
          </TabsContent>

          {/* AI Prompt Packs Tab */}
          <TabsContent value="prompts" className="max-h-[72vh] overflow-y-auto px-6 pb-6 pt-4">
            <PromptPacksPanel />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
