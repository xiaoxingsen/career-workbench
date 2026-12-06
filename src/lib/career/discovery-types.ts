import type { Requirement } from './types';
import type {
  CareerProfileView,
  DiscoveryVisualSummary,
  JobLensEvaluation,
  MatchLensView,
} from './matching/types';

export type DiscoveryFitLevel = 'strong' | 'match' | 'cautious' | 'unfit' | 'unknown';
export type DiscoveryJobStatus = 'new' | 'shortlisted' | 'imported' | 'greeted' | 'applied' | 'ignored';
export type DiscoveryInterviewMode = 'any' | 'online' | 'onsite';
export type DiscoveryGreetingPolicy = 'custom_message' | 'app_preset' | 'manual_only';

export interface MatchEvidenceRef {
  factId: string;
  section: string;
  group: string;
  text: string;
}

export interface MatchSignal {
  label: string;
  status: 'evidenced' | 'unverified' | 'missing';
  evidenceFacts: MatchEvidenceRef[];
}

export interface MatchBreakdownItem {
  requirementId: string;
  kind: Requirement['kind'];
  text: string;
  status: 'evidenced' | 'partial_unverified' | 'gap';
  signals: MatchSignal[];
  evidenceFacts: MatchEvidenceRef[];
}

export interface DiscoveryPlatformConfig {
  id: string;
  name: string;
  builtin: boolean;
  enabled: boolean;
  priority: number;
  dailyLimit: number;
  greetingPolicy: DiscoveryGreetingPolicy;
  repeatChat: boolean;
  baseUrl: string;
  note?: string;
}

export const BUILTIN_PLATFORM_PRESETS: DiscoveryPlatformConfig[] = [
  {
    id: 'boss',
    name: 'BOSS直聘',
    builtin: true,
    enabled: true,
    priority: 1,
    dailyLimit: 120,
    greetingPolicy: 'custom_message',
    repeatChat: false,
    baseUrl: 'https://www.zhipin.com',
    note: '支持自定义招呼语与图片简历沟通',
  },
  {
    id: 'liepin',
    name: '猎聘',
    builtin: true,
    enabled: true,
    priority: 2,
    dailyLimit: 120,
    greetingPolicy: 'app_preset',
    repeatChat: false,
    baseUrl: 'https://www.liepin.com',
    note: '建议先在猎聘 App 设置预设招呼语，避免触发主动发消息上限',
  },
  {
    id: 'zhilian',
    name: '智联招聘',
    builtin: true,
    enabled: false,
    priority: 3,
    dailyLimit: 100,
    greetingPolicy: 'manual_only',
    repeatChat: false,
    baseUrl: 'https://www.zhaopin.com',
  },
  {
    id: '51job',
    name: '前程无忧',
    builtin: true,
    enabled: false,
    priority: 4,
    dailyLimit: 100,
    greetingPolicy: 'manual_only',
    repeatChat: false,
    baseUrl: 'https://www.51job.com',
  },
  {
    id: 'yupao',
    name: '鱼泡直聘',
    builtin: true,
    enabled: false,
    priority: 5,
    dailyLimit: 80,
    greetingPolicy: 'custom_message',
    repeatChat: false,
    baseUrl: 'https://www.yupao.com',
  },
  {
    id: 'maimai',
    name: '脉脉',
    builtin: true,
    enabled: false,
    priority: 6,
    dailyLimit: 50,
    greetingPolicy: 'manual_only',
    repeatChat: false,
    baseUrl: 'https://maimai.cn',
  },
  {
    id: 'lagou',
    name: '拉勾网',
    builtin: true,
    enabled: false,
    priority: 7,
    dailyLimit: 60,
    greetingPolicy: 'manual_only',
    repeatChat: false,
    baseUrl: 'https://www.lagou.com',
  },
];

export interface DiscoverySettingsView {
  platforms: DiscoveryPlatformConfig[];
  companyBlacklist: string[];
  keywordBlacklist: string[];
  excludeHeadhunter: boolean;
  excludeInactiveHr: boolean;
  interviewMode: DiscoveryInterviewMode;
  minSalaryK: number;
  customGreetingPrompt: string;
  updatedAt: string | null;
}

export interface DiscoveredJobView {
  id: string;
  platform: string;
  platformName: string;
  externalId: string;
  company: string;
  title: string;
  salary: string;
  city: string;
  experience: string;
  education: string;
  hrName: string;
  hrActive: string;
  headhunter: boolean;
  publishTime: string;
  url: string;
  jd: string;
  requirements: Requirement[];
  matchScore: number;
  fitLevel: DiscoveryFitLevel;
  missingSkills: string[];
  highlights: string[];
  matchBreakdown: MatchBreakdownItem[];
  unverifiedThresholds: string[];
  scoredMasterRevision: number;
  greetingDraft: string;
  status: DiscoveryJobStatus;
  filterReasons: string[];
  linkedJobId: string | null;
  applicationId?: string | null;
  applicationStatus?: string | null;
  latestDraftId: string | null;
  latestDraftVersion?: number | null;
  latestFinalId: string | null;
  latestFinalVersion?: number | null;
  sourceMeta: Record<string, unknown>;
  /** Active lens evaluation (multi-dimensional score + potential + quadrant); optional additive field. */
  lensEvaluation?: JobLensEvaluation;
  createdAt: string;
  updatedAt: string;
}

export interface DiscoveryStats {
  total: number;
  shortlisted: number;
  highMatch: number;
  filtered: number;
  applied: number;
  byPlatform: Record<string, number>;
}

export interface DiscoveryListResponse {
  items: DiscoveredJobView[];
  stats: DiscoveryStats;
  settings: DiscoverySettingsView;
  masterRevision: number;
  staleCount: number;
  /** Pluggable scoring lenses & visual workbench summary (v0.10.0). */
  activeLensId?: string;
  lenses?: MatchLensView[];
  visualSummary?: DiscoveryVisualSummary;
  careerProfile?: CareerProfileView;
}

export interface RawDiscoveredJob {
  platform?: string;
  externalId?: string;
  company: string;
  title: string;
  salary?: string;
  city?: string;
  experience?: string;
  education?: string;
  hrName?: string;
  hrActive?: string;
  headhunter?: boolean;
  publishTime?: string;
  url?: string;
  jd?: string;
  status?: DiscoveryJobStatus;
  sourceMeta?: Record<string, unknown>;
}

export const FIT_LEVEL_META: Record<DiscoveryFitLevel, { label: string; badge: string }> = {
  strong: {
    label: '高度匹配',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
  },
  match: {
    label: '较为匹配',
    badge: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800',
  },
  cautious: {
    label: '存在缺口',
    badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  },
  unfit: {
    label: '匹配度低',
    badge: 'bg-zinc-100 text-zinc-600 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700',
  },
  unknown: {
    label: '待评估',
    badge: 'bg-zinc-100 text-zinc-500 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  },
};

export const DISCOVERY_STATUS_META: Record<DiscoveryJobStatus, { label: string; badge: string }> = {
  new: { label: '待筛选', badge: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' },
  shortlisted: { label: '已收藏', badge: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300' },
  imported: { label: '已转入改简历', badge: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300' },
  greeted: { label: '已打招呼', badge: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300' },
  applied: { label: '已投递', badge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' },
  ignored: { label: '已忽略', badge: 'bg-zinc-100 text-zinc-400 dark:bg-zinc-800/70 dark:text-zinc-500' },
};

export function platformDisplayName(
  platformId: string,
  platforms?: DiscoveryPlatformConfig[],
): string {
  const clean = platformId.trim().toLowerCase();
  const custom = platforms?.find((p) => p.id.toLowerCase() === clean);
  if (custom) return custom.name;
  const preset = BUILTIN_PLATFORM_PRESETS.find((p) => p.id === clean);
  return preset?.name ?? (platformId || '其他来源');
}
