export type LiveSearchStatus =
  | 'ok'
  | 'login_required'
  | 'challenge'
  | 'circuit_broken'
  | 'aborted'
  | 'error';

export type FaultScope = 'platform' | 'queue';

export interface LiveJobRecord {
  platform: string;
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
  sourceMeta?: Record<string, unknown>;
}

export type FilterExperience =
  | 'any'
  | 'student'
  | 'fresh'
  | 'lt1'
  | 'y1_3'
  | 'y3_5'
  | 'y5_10'
  | 'gt10';

export type FilterDegree = 'any' | 'associate' | 'bachelor' | 'master' | 'phd';

export type FilterSalaryBand =
  | 'any'
  | 'lt10k'
  | 'k10_20'
  | 'k20_35'
  | 'k20_50'
  | 'gt50k';

export type FilterCompanyScale =
  | 'any'
  | 's0_99'
  | 's100_499'
  | 's500_999'
  | 's1000_9999'
  | 'gt10000';

export type FilterFinancingStage =
  | 'any'
  | 'angel'
  | 'a'
  | 'b'
  | 'c'
  | 'd_plus'
  | 'listed'
  | 'no_need';

export type FilterJobType = 'any' | 'fulltime' | 'parttime';

export type FilterPublishTime = 'any' | 'd1' | 'd3' | 'd7' | 'd30';

export interface PlatformSearchFilters {
  experience?: FilterExperience;
  degree?: FilterDegree;
  salaryBand?: FilterSalaryBand;
  companyScale?: FilterCompanyScale;
  financingStage?: FilterFinancingStage;
  jobType?: FilterJobType;
  publishTime?: FilterPublishTime;
  directRecruitOnly?: boolean;
  extraQueryParams?: string;
}

export interface LiveSearchInput {
  platform: string;
  keyword: string;
  city?: string;
  maxCount?: number;
  enrichDetails?: boolean;
  customBaseUrl?: string;
  filters?: PlatformSearchFilters;
}

export interface LiveCaptureInput {
  platform?: string;
  maxCount?: number;
  enrichDetails?: boolean;
  customBaseUrl?: string;
}

export interface LiveSearchResult {
  status: LiveSearchStatus;
  platform: string;
  jobs: LiveJobRecord[];
  enrichedCount: number;
  message: string;
  warnings: string[];
}

export interface PlatformSessionInfo {
  platform: string;
  loggedIn: boolean;
  windowOpen: boolean;
  currentUrl?: string;
  loadError?: string;
}

export interface DiscoveryProgressEvent {
  phase: 'opening' | 'loading' | 'extracting' | 'enriching' | 'done' | 'paused' | 'error';
  platform: string;
  message: string;
  collected: number;
  enriched: number;
  total?: number;
}

export interface LiveDiscoveryAdapter {
  readonly id: string;
  readonly name: string;
  readonly domains: readonly string[];
  readonly loginUrl: string;
  readonly authCookieNames: readonly string[];
  readonly supportsKeywordSearch: boolean;
  readonly apiUrlPatterns?: readonly string[];
  buildSearchUrl(query: {
    keyword: string;
    city?: string;
    filters?: PlatformSearchFilters;
    page?: number;
  }): string;
  listExtractionScript(): string;
  detailPageExtractionScript(): string;
  isDetailPageUrl?(url: string): boolean;
  enrichDetailScript?(url: string, job?: LiveJobRecord): string;
  parseDetailHtml?(html: string): Partial<LiveJobRecord> | null;
  parseApiResponse?(
    url: string,
    body: unknown,
  ): { jobs: LiveJobRecord[]; status?: 'login_required' | 'challenge' | 'session_expired' } | null;
  parseDetailApiResponse?(
    url: string,
    body: unknown,
  ): { externalId?: string; patch: Partial<LiveJobRecord>; status?: 'login_required' | 'challenge' } | null;
  selectCardForInlineDetailScript?(job: LiveJobRecord): string;
  readInlineDetailScript?(options: {
    previousJd?: string;
    expectedTitle?: string;
    expectedId?: string;
  }): string;
}
