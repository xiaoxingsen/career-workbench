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

export interface LiveSearchInput {
  platform: string;
  keyword: string;
  city?: string;
  maxCount?: number;
  enrichDetails?: boolean;
  customBaseUrl?: string;
}

export interface LiveCaptureInput {
  platform?: string;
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
  buildSearchUrl(query: { keyword: string; city?: string }): string;
  listExtractionScript(): string;
  detailPageExtractionScript(): string;
  enrichDetailScript?(url: string): string;
  parseDetailHtml?(html: string): Partial<LiveJobRecord> | null;
  parseApiResponse?(
    url: string,
    body: unknown,
  ): { jobs: LiveJobRecord[]; status?: 'login_required' | 'challenge' | 'session_expired' } | null;
}
