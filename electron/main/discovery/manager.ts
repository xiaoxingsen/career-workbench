import { BrowserWindow, session } from 'electron';
import { resolveAdapter } from './adapters/registry';
import {
  buildDeliveryScript,
  classifyDeliveryFault,
  type ElectronDeliveryRequest,
  type ElectronDeliveryResult,
} from './delivery-scripts';
import type {
  DiscoveryProgressEvent,
  LiveCaptureInput,
  LiveDiscoveryAdapter,
  LiveJobRecord,
  LiveSearchInput,
  LiveSearchResult,
  PlatformSessionInfo,
} from './types';
import {
  detectChallengeText,
  detectPlatformFromUrl,
  hasPrivateUseChars,
  mergeLiveJob,
  sanitizeJobSalary,
  sanitizeJobTitle,
  websiteUserAgent,
} from './utils';

export const DISCOVERY_PARTITION = 'persist:career-discovery';

interface DomExtractPayload {
  url?: string;
  title?: string;
  bodySample?: string;
  hasLoginPrompt?: boolean;
  inlineDesc?: string;
  jobs?: LiveJobRecord[];
}

function randomDelayMs(minMs: number, maxMs: number): number {
  return minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface PassiveApiCaptureController {
  getCapturedJobs: () => LiveJobRecord[];
  getDetailPatch: (externalId?: string) => Partial<LiveJobRecord> | undefined;
  getAuthStatus: () => 'login_required' | 'challenge' | null;
  flush: () => Promise<void>;
  stop: () => Promise<void>;
}

function applyJobPatch(job: LiveJobRecord, patch: Partial<LiveJobRecord>): boolean {
  let enrichedJd = false;
  if (typeof patch.jd === 'string' && patch.jd.trim().length > (job.jd ?? '').trim().length) {
    job.jd = patch.jd.trim();
    enrichedJd = job.jd.length > 20;
  }
  if (typeof patch.title === 'string' && patch.title.trim()) {
    const clean = sanitizeJobTitle(patch.title, patch.salary);
    if (clean && !hasPrivateUseChars(clean)) job.title = clean;
  }
  if (typeof patch.salary === 'string' && patch.salary.trim()) {
    const clean = sanitizeJobSalary(patch.salary).salary;
    if (clean) {
      job.salary = clean;
      if (job.sourceMeta) delete job.sourceMeta.salaryObfuscated;
    }
  }
  if (typeof patch.city === 'string' && patch.city.trim() && !hasPrivateUseChars(patch.city)) {
    job.city = patch.city.trim();
  }
  if (
    typeof patch.company === 'string' &&
    patch.company.trim() &&
    patch.company !== '未标注公司' &&
    job.company === '未标注公司'
  ) {
    job.company = patch.company.trim();
  }
  if (typeof patch.experience === 'string' && patch.experience.trim() && !job.experience) {
    job.experience = patch.experience.trim();
  }
  if (typeof patch.education === 'string' && patch.education.trim() && !job.education) {
    job.education = patch.education.trim();
  }
  if (typeof patch.hrName === 'string' && patch.hrName.trim() && !job.hrName) {
    job.hrName = patch.hrName.trim();
  }
  if (typeof patch.hrActive === 'string' && patch.hrActive.trim()) {
    job.hrActive = patch.hrActive.trim();
  }
  return enrichedJd;
}

async function attachPassiveApiCapture(
  win: BrowserWindow,
  adapter: LiveDiscoveryAdapter,
): Promise<PassiveApiCaptureController> {
  const capturedMap = new Map<string, LiveJobRecord>();
  const detailPatches = new Map<string, Partial<LiveJobRecord>>();
  let authStatus: 'login_required' | 'challenge' | null = null;
  const inflight = new Set<Promise<void>>();

  const patterns = adapter.apiUrlPatterns ?? [];
  if (patterns.length === 0 || (!adapter.parseApiResponse && !adapter.parseDetailApiResponse)) {
    return {
      getCapturedJobs: () => [],
      getDetailPatch: () => undefined,
      getAuthStatus: () => null,
      flush: async () => {},
      stop: async () => {},
    };
  }

  const wc = win.webContents;
  const pendingRequests = new Map<string, string>();
  let attachedByUs = false;
  let active = false;

  const processResponseBody = async (requestId: string, url: string) => {
    try {
      if (win.isDestroyed()) return;
      const res = (await wc.debugger.sendCommand('Network.getResponseBody', {
        requestId,
      })) as { body?: string; base64Encoded?: boolean };
      const raw = res?.base64Encoded
        ? Buffer.from(res.body ?? '', 'base64').toString('utf8')
        : (res?.body ?? '');
      if (!raw) return;
      const body = JSON.parse(raw) as unknown;

      if (adapter.parseApiResponse) {
        const parsed = adapter.parseApiResponse(url, body);
        if (parsed) {
          if (parsed.status === 'login_required' || parsed.status === 'challenge') {
            authStatus = parsed.status;
          }
          for (const item of parsed.jobs) {
            const key = item.externalId || item.url || `${item.company}::${item.title}`;
            const prev = capturedMap.get(key);
            capturedMap.set(key, prev ? mergeLiveJob(prev, item) : item);
          }
        }
      }

      if (adapter.parseDetailApiResponse) {
        const detail = adapter.parseDetailApiResponse(url, body);
        if (detail) {
          if (detail.status === 'login_required' || detail.status === 'challenge') {
            authStatus = detail.status;
          }
          const key = detail.externalId || detail.patch.externalId;
          if (key) {
            const prev = detailPatches.get(key) ?? {};
            const prevJd = (prev.jd ?? '').trim();
            const nextJd = (detail.patch.jd ?? '').trim();
            detailPatches.set(key, {
              ...prev,
              ...detail.patch,
              ...(prevJd.length > nextJd.length ? { jd: prevJd } : {}),
            });
          }
        }
      }
    } catch {
      // Passive capture is best-effort; fallback DOM/card fetch remains active
    }
  };

  const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
    if (!active) return;
    if (method === 'Network.responseReceived') {
      const requestId = typeof params.requestId === 'string' ? params.requestId : '';
      const response = (params.response && typeof params.response === 'object'
        ? params.response
        : {}) as Record<string, unknown>;
      const url = typeof response.url === 'string' ? response.url : '';
      const status = typeof response.status === 'number' ? response.status : 0;
      if (requestId && url && status >= 200 && status < 400 && patterns.some((p) => url.includes(p))) {
        if (pendingRequests.size > 200) {
          const oldest = pendingRequests.keys().next().value;
          if (oldest) pendingRequests.delete(oldest);
        }
        pendingRequests.set(requestId, url);
      }
    } else if (method === 'Network.loadingFinished') {
      const requestId = typeof params.requestId === 'string' ? params.requestId : '';
      const url = pendingRequests.get(requestId);
      if (url) {
        pendingRequests.delete(requestId);
        const task = processResponseBody(requestId, url).finally(() => {
          inflight.delete(task);
        });
        inflight.add(task);
      }
    } else if (method === 'Network.loadingFailed') {
      const requestId = typeof params.requestId === 'string' ? params.requestId : '';
      if (requestId) pendingRequests.delete(requestId);
    }
  };

  try {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      attachedByUs = true;
    }
    wc.debugger.on('message', onMessage);
    await wc.debugger.sendCommand('Network.enable', {});
    active = true;
  } catch {
    wc.debugger.removeListener('message', onMessage);
    if (attachedByUs && wc.debugger.isAttached()) {
      try {
        wc.debugger.detach();
      } catch {}
    }
    attachedByUs = false;
    active = false;
  }

  return {
    getCapturedJobs: () => Array.from(capturedMap.values()),
    getDetailPatch: (externalId?: string) => (externalId ? detailPatches.get(externalId) : undefined),
    getAuthStatus: () => authStatus,
    flush: async () => {
      if (inflight.size > 0) {
        await Promise.allSettled(Array.from(inflight));
      }
    },
    stop: async () => {
      active = false;
      pendingRequests.clear();
      try {
        wc.debugger.removeListener('message', onMessage);
      } catch {}
      if (inflight.size > 0) {
        await Promise.allSettled(Array.from(inflight));
      }
      if (!win.isDestroyed() && attachedByUs) {
        try {
          await wc.debugger.sendCommand('Network.disable', {}).catch(() => {});
        } catch {}
        try {
          if (wc.debugger.isAttached()) wc.debugger.detach();
        } catch {}
      }
    },
  };
}

export class DiscoveryManager {
  private win: BrowserWindow | null = null;
  private activePlatform = 'boss';
  private abortController: AbortController | null = null;
  private emitProgress: (event: DiscoveryProgressEvent) => void;

  constructor(options: { onProgress?: (event: DiscoveryProgressEvent) => void } = {}) {
    this.emitProgress = options.onProgress ?? (() => {});
  }

  setProgressListener(listener: (event: DiscoveryProgressEvent) => void): void {
    this.emitProgress = listener;
  }

  private getSession() {
    return session.fromPartition(DISCOVERY_PARTITION);
  }

  private ensureWindow(adapter: LiveDiscoveryAdapter): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) {
      this.win.setTitle(`岗位采集浏览窗 · ${adapter.name}`);
      return this.win;
    }

    const ses = this.getSession();
    const created = new BrowserWindow({
      width: 1100,
      height: 780,
      minWidth: 760,
      minHeight: 540,
      show: true,
      autoHideMenuBar: true,
      title: `岗位采集浏览窗 · ${adapter.name}`,
      webPreferences: {
        partition: DISCOVERY_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
      },
    });
    created.removeMenu();

    const wc = created.webContents;
    wc.setUserAgent(websiteUserAgent(wc.getUserAgent()));

    // Keep target=_blank job detail links inside the same controlled discovery window
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void wc.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url) && url !== 'about:blank') {
        event.preventDefault();
      }
    });
    wc.on('will-attach-webview', (event) => {
      event.preventDefault();
    });

    created.on('closed', () => {
      if (this.win === created) {
        this.win = null;
        this.abortSearch();
      }
    });

    // Keep session warm across runs; partition persists under userData/Partitions/career-discovery
    void ses;
    this.win = created;
    return created;
  }

  private async loadUrl(
    win: BrowserWindow,
    url: string,
    signal: AbortSignal,
    timeoutMs = 20000,
  ): Promise<void> {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const wc = win.webContents;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        wc.removeListener('did-finish-load', onLoad);
        wc.removeListener('did-fail-load', onFail);
        fn();
      };
      const onLoad = () => done(resolve);
      const onFail = (_e: unknown, code: number, desc: string, _url: string, isMainFrame: boolean) => {
        // -3 = ERR_ABORTED (normal on redirect/cancel)
        if (!isMainFrame || code === -3) return;
        done(() => reject(new Error(`页面加载失败（${code}: ${desc}）`)));
      };
      const onAbort = () => done(() => reject(new DOMException('Aborted', 'AbortError')));
      const timer = setTimeout(() => done(resolve), timeoutMs);

      signal.addEventListener('abort', onAbort, { once: true });
      wc.on('did-finish-load', onLoad);
      wc.on('did-fail-load', onFail);
      void wc.loadURL(url).catch((err) => {
        // Ignore ERR_ABORTED from redirect chains
        if (String(err).includes('ERR_ABORTED')) return;
        done(() => reject(err));
      });
    });
  }

  async getSessionStatus(platforms: string[]): Promise<PlatformSessionInfo[]> {
    const ses = this.getSession();
    const windowOpen = Boolean(this.win && !this.win.isDestroyed());
    const currentUrl = windowOpen ? this.win?.webContents.getURL() : undefined;

    const results: PlatformSessionInfo[] = [];
    for (const platform of platforms) {
      const adapter = resolveAdapter(platform);
      let loggedIn = false;
      try {
        for (const domain of adapter.domains) {
          const cookies = await ses.cookies.get({ domain });
          if (adapter.authCookieNames.length > 0) {
            if (cookies.some((c) => adapter.authCookieNames.includes(c.name) && Boolean(c.value))) {
              loggedIn = true;
              break;
            }
          } else if (cookies.length > 0) {
            loggedIn = true;
            break;
          }
        }
      } catch {
        loggedIn = false;
      }
      results.push({
        platform,
        loggedIn,
        windowOpen,
        currentUrl: windowOpen ? currentUrl : undefined,
      });
    }
    return results;
  }

  async openLoginWindow(input: { platform: string; url?: string }): Promise<PlatformSessionInfo> {
    const adapter = resolveAdapter(input.platform, { baseUrl: input.url });
    this.activePlatform = adapter.id;
    const win = this.ensureWindow(adapter);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();

    const target = input.url || adapter.loginUrl;
    if (target) {
      await win.webContents.loadURL(target).catch(() => {});
    }
    const [status] = await this.getSessionStatus([adapter.id]);
    return status;
  }

  async clearSession(platform: string): Promise<void> {
    const adapter = resolveAdapter(platform);
    const ses = this.getSession();
    for (const domain of adapter.domains) {
      const cookies = await ses.cookies.get({ domain });
      for (const cookie of cookies) {
        const rawDomain = cookie.domain || domain;
        const host = rawDomain.startsWith('.') ? rawDomain.slice(1) : rawDomain;
        const url = `https://${host}${cookie.path || '/'}`;
        await ses.cookies.remove(url, cookie.name).catch(() => {});
      }
    }
    await ses.clearStorageData({ storages: ['localstorage'] }).catch(() => {});
  }

  abortSearch(): void {
    this.abortController?.abort();
    this.abortController = null;
  }

  private async extractListWithWait(
    win: BrowserWindow,
    adapter: LiveDiscoveryAdapter,
    signal: AbortSignal,
    maxWaitMs = 6500,
  ): Promise<DomExtractPayload> {
    const deadline = Date.now() + maxWaitMs;
    let last: DomExtractPayload = { jobs: [] };

    while (Date.now() < deadline) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const snapshot = (await win.webContents.executeJavaScript(
        adapter.listExtractionScript(),
        true,
      )) as DomExtractPayload;
      last = snapshot ?? { jobs: [] };
      if (detectChallengeText(last.title ?? '', last.url ?? '', last.bodySample ?? '')) {
        return last;
      }
      if ((last.jobs?.length ?? 0) > 0) {
        return last;
      }
      if (last.hasLoginPrompt) {
        return last;
      }
      await sleepAbortable(750, signal);
    }
    return last;
  }

  private async enrichCollectedJobs(
    win: BrowserWindow,
    adapter: LiveDiscoveryAdapter,
    jobs: LiveJobRecord[],
    signal: AbortSignal,
    capture?: PassiveApiCaptureController,
  ): Promise<{
    enrichedCount: number;
    haltedBy: 'challenge' | 'circuit_broken' | null;
    warnings: string[];
  }> {
    if (
      jobs.length === 0 ||
      (!adapter.enrichDetailScript &&
        !(adapter.selectCardForInlineDetailScript && adapter.readInlineDetailScript))
    ) {
      return { enrichedCount: 0, haltedBy: null, warnings: [] };
    }

    let enrichedCount = 0;
    let consecutiveFailures = 0;
    let lastFailureReason = '';
    let lastInlineJd = '';
    const warnings: string[] = [];

    for (let i = 0; i < jobs.length; i++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const job = jobs[i];

      // Step A: Apply passive detail API capture (e.g., job/detail.json) if already received
      const passivePatch = capture?.getDetailPatch(job.externalId);
      if (passivePatch) {
        applyJobPatch(job, passivePatch);
      }
      if (job.jd && job.jd.trim().length > 40) {
        enrichedCount += 1;
        consecutiveFailures = 0;
        lastInlineJd = job.jd.trim();
        continue;
      }

      if (!job.url && !job.externalId) continue;

      this.emitProgress({
        phase: 'enriching',
        platform: adapter.id,
        message: `正在补齐岗位详情（${i + 1}/${jobs.length}）：${job.company} · ${job.title}`,
        collected: jobs.length,
        enriched: enrichedCount,
        total: jobs.length,
      });

      let enrichedThisJob = false;

      // Step B: For split-pane search pages (e.g., BOSS), gently click visible card and read rendered detail / passive JSON
      const currentUrl = win.isDestroyed() ? '' : win.webContents.getURL();
      const onListPage = !(adapter.isDetailPageUrl?.(currentUrl) ?? false);
      if (
        onListPage &&
        adapter.selectCardForInlineDetailScript &&
        adapter.readInlineDetailScript
      ) {
        await sleepAbortable(randomDelayMs(900, 1500), signal);
        try {
          const selectRes = (await win.webContents.executeJavaScript(
            adapter.selectCardForInlineDetailScript(job),
            true,
          )) as { clicked?: boolean } | null;

          if (selectRes?.clicked) {
            const pollDeadline = Date.now() + 2800;
            while (Date.now() < pollDeadline) {
              if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
              await sleepAbortable(350, signal);
              await capture?.flush();

              const authState = capture?.getAuthStatus();
              if (authState === 'challenge' || authState === 'login_required') {
                warnings.push('平台返回安全验证或登录校验提示，已立即暂停详情补齐并保留已抓到的岗位卡片。');
                return { enrichedCount, haltedBy: 'challenge', warnings };
              }

              const freshPatch = capture?.getDetailPatch(job.externalId);
              if (freshPatch && applyJobPatch(job, freshPatch)) {
                lastInlineJd = (job.jd ?? '').trim();
                enrichedCount += 1;
                consecutiveFailures = 0;
                enrichedThisJob = true;
                break;
              }

              const inlineRes = (await win.webContents.executeJavaScript(
                adapter.readInlineDetailScript({
                  previousJd: lastInlineJd,
                  expectedTitle: job.title,
                  expectedId: job.externalId,
                }),
                true,
              )) as {
                matched?: boolean;
                jd?: string;
                salary?: string;
                city?: string;
                hrName?: string;
                hrActive?: string;
              } | null;

              if (inlineRes?.matched && inlineRes.jd && inlineRes.jd.trim().length > 20) {
                applyJobPatch(job, inlineRes);
                lastInlineJd = inlineRes.jd.trim();
                enrichedCount += 1;
                consecutiveFailures = 0;
                enrichedThisJob = true;
                break;
              }
            }
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          lastFailureReason = err instanceof Error ? err.message : '页面分栏详情读取异常';
        }
      }

      if (enrichedThisJob) continue;

      // Step C: Fallback to direct detail API/HTML request (with securityId/lid tokens when present)
      if (!adapter.enrichDetailScript || !job.url) {
        consecutiveFailures += 1;
        lastFailureReason = lastFailureReason || '右侧分栏未返回岗位详情';
      } else {
        await sleepAbortable(randomDelayMs(1100, 2000), signal);

        try {
          const script = adapter.enrichDetailScript(job.url, job);
          if (script === 'null') {
            consecutiveFailures += 1;
            lastFailureReason = '缺少详情请求标识';
          } else {
            const res = (await win.webContents.executeJavaScript(script, true)) as Record<string, unknown> | null;
            if (!res) {
              consecutiveFailures += 1;
              lastFailureReason = '详情接口返回空响应';
            } else if (res.errorCode === 35 || res.errorCode === 36 || res.errorCode === 37) {
              warnings.push('平台返回安全验证或登录校验提示，已立即暂停详情补齐并保留已抓到的岗位卡片。');
              return { enrichedCount, haltedBy: 'challenge', warnings };
            } else if (typeof res.errorCode === 'number') {
              consecutiveFailures += 1;
              lastFailureReason = `详情接口错误码 ${res.errorCode}${res.errorMessage ? `（${String(res.errorMessage)}）` : ''}`;
            } else if (typeof res.html === 'string' && adapter.parseDetailHtml) {
              if (detectChallengeText('', job.url, res.html.slice(0, 4000))) {
                warnings.push('详情请求触发人机验证，已立即暂停并保留已抓到的岗位卡片。');
                return { enrichedCount, haltedBy: 'challenge', warnings };
              }
              const parsed = adapter.parseDetailHtml(res.html);
              if (parsed && applyJobPatch(job, parsed)) {
                enrichedCount += 1;
                consecutiveFailures = 0;
              } else {
                consecutiveFailures += 1;
                lastFailureReason = '详情页面未解析出 JD 正文';
              }
            } else if (typeof res.jd === 'string') {
              if (applyJobPatch(job, res as Partial<LiveJobRecord>)) {
                enrichedCount += 1;
                consecutiveFailures = 0;
              } else {
                consecutiveFailures += 1;
                lastFailureReason = '详情接口 JD 正文为空';
              }
            } else {
              consecutiveFailures += 1;
              lastFailureReason = '详情返回结构未包含正文';
            }
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          consecutiveFailures += 1;
          lastFailureReason = err instanceof Error ? err.message : '详情请求执行异常';
        }
      }

      if (consecutiveFailures >= 4) {
        const reasonSuffix = lastFailureReason ? `（最近原因：${lastFailureReason}）` : '';
        warnings.push(`连续 4 次详情拉取失败，已触发熔断保护，保留当前已采集岗位卡片${reasonSuffix}。`);
        return { enrichedCount, haltedBy: 'circuit_broken', warnings };
      }
    }

    return { enrichedCount, haltedBy: null, warnings };
  }

  async runSearch(input: LiveSearchInput): Promise<LiveSearchResult> {
    this.abortSearch();
    const controller = new AbortController();
    this.abortController = controller;
    const { signal } = controller;

    const adapter = resolveAdapter(input.platform, { baseUrl: input.customBaseUrl });
    this.activePlatform = adapter.id;
    const maxCount = Math.min(Math.max(1, Number(input.maxCount) || 15), 40);
    const enrichDetails = input.enrichDetails !== false;

    const win = this.ensureWindow(adapter);
    if (win.isMinimized()) win.restore();
    win.show();

    if (!adapter.supportsKeywordSearch) {
      const target = input.customBaseUrl || adapter.loginUrl;
      this.emitProgress({
        phase: 'opening',
        platform: adapter.id,
        message: `正在打开 ${adapter.name}，请在弹出的浏览窗中登录并搜索目标岗位后点击「抓取当前浏览页」`,
        collected: 0,
        enriched: 0,
      });
      await this.loadUrl(win, target, signal).catch(() => {});
      win.focus();
      return {
        status: 'ok',
        platform: adapter.id,
        jobs: [],
        enrichedCount: 0,
        message: `已打开 ${adapter.name} 浏览窗；该平台请手动搜岗后点击「抓取当前浏览页」导入岗位。`,
        warnings: [],
      };
    }

    let capture: PassiveApiCaptureController | null = null;
    try {
      capture = await attachPassiveApiCapture(win, adapter);
      const searchUrl = adapter.buildSearchUrl({ keyword: input.keyword, city: input.city });
      this.emitProgress({
        phase: 'loading',
        platform: adapter.id,
        message: `正在打开 ${adapter.name} 搜索「${input.keyword}」…`,
        collected: 0,
        enriched: 0,
      });
      await this.loadUrl(win, searchUrl, signal);
      await sleepAbortable(1600, signal);
      await capture.flush();

      this.emitProgress({
        phase: 'extracting',
        platform: adapter.id,
        message: `正在读取 ${adapter.name} 岗位列表…`,
        collected: 0,
        enriched: 0,
      });

      let snap = await this.extractListWithWait(win, adapter, signal);
      await capture.flush();

      const apiAuth = capture.getAuthStatus();
      if (apiAuth === 'challenge' || detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')) {
        win.focus();
        this.emitProgress({
          phase: 'paused',
          platform: adapter.id,
          message: `${adapter.name} 触发安全验证，请在浏览窗内手动完成后重试`,
          collected: 0,
          enriched: 0,
        });
        return {
          status: 'challenge',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: `${adapter.name} 需要人工完成安全验证/滑块，请直接在弹出的浏览窗中完成后再点采集。`,
          warnings: [],
        };
      }

      const collectedMap = new Map<string, LiveJobRecord>();
      const pushJobs = (rows: LiveJobRecord[]) => {
        for (const item of rows) {
          const key = item.externalId || item.url || `${item.company}::${item.title}`;
          const prev = collectedMap.get(key);
          collectedMap.set(key, prev ? mergeLiveJob(prev, item) : item);
        }
      };
      // Prefer clean passive JSON list data, merged with DOM fallback
      pushJobs(capture.getCapturedJobs());
      pushJobs(snap.jobs ?? []);

      if (
        collectedMap.size === 0 &&
        (apiAuth === 'login_required' || snap.hasLoginPrompt || /login|passport/i.test(snap.url ?? ''))
      ) {
        win.focus();
        this.emitProgress({
          phase: 'paused',
          platform: adapter.id,
          message: `${adapter.name} 需要先扫码登录`,
          collected: 0,
          enriched: 0,
        });
        return {
          status: 'login_required',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: `请先在弹出的浏览窗中扫码登录 ${adapter.name}，登录成功后再次点击「开始实时采集」。`,
          warnings: [],
        };
      }

      // Gently scroll at most 2 times if we still need more cards
      for (let round = 0; round < 2 && collectedMap.size < maxCount && collectedMap.size > 0; round++) {
        await win.webContents.executeJavaScript('window.scrollBy(0, Math.floor(window.innerHeight * 0.85))', true);
        await sleepAbortable(randomDelayMs(1100, 1700), signal);
        snap = await this.extractListWithWait(win, adapter, signal, 2500);
        await capture.flush();
        if (
          capture.getAuthStatus() === 'challenge' ||
          detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')
        ) {
          win.focus();
          break;
        }
        pushJobs(capture.getCapturedJobs());
        pushJobs(snap.jobs ?? []);
      }

      const jobs = Array.from(collectedMap.values()).slice(0, maxCount);
      if (jobs.length === 0) {
        win.focus();
        return {
          status: 'login_required',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: `未在当前页面读到岗位卡片。如尚未登录或需滑块验证，请在 ${adapter.name} 浏览窗处理后再试。`,
          warnings: [],
        };
      }

      // Apply any detail patches already captured from initial page load (e.g. default first item)
      for (const job of jobs) {
        const patch = capture.getDetailPatch(job.externalId);
        if (patch) applyJobPatch(job, patch);
      }

      let enrichedCount = jobs.filter((j) => Boolean(j.jd && j.jd.trim().length > 20)).length;
      let warnings: string[] = [];
      let status: LiveSearchResult['status'] = 'ok';
      if (enrichDetails) {
        const enrichRes = await this.enrichCollectedJobs(win, adapter, jobs, signal, capture);
        enrichedCount = enrichRes.enrichedCount;
        warnings = enrichRes.warnings;
        if (enrichRes.haltedBy === 'challenge') {
          status = 'challenge';
          win.focus();
        } else if (enrichRes.haltedBy === 'circuit_broken') {
          status = 'circuit_broken';
        }
      }

      this.emitProgress({
        phase: 'done',
        platform: adapter.id,
        message: `采集完成：共获取 ${jobs.length} 个岗位（含完整详情 ${enrichedCount} 个）`,
        collected: jobs.length,
        enriched: enrichedCount,
        total: jobs.length,
      });

      return {
        status,
        platform: adapter.id,
        jobs,
        enrichedCount,
        message: `从 ${adapter.name} 采集到 ${jobs.length} 个岗位（补齐完整 JD ${enrichedCount} 个）`,
        warnings,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          status: 'aborted',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: '已手动停止实时采集。',
          warnings: [],
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.emitProgress({
        phase: 'error',
        platform: adapter.id,
        message: `采集失败：${msg}`,
        collected: 0,
        enriched: 0,
      });
      return {
        status: 'error',
        platform: adapter.id,
        jobs: [],
        enrichedCount: 0,
        message: msg,
        warnings: [],
      };
    } finally {
      if (capture) {
        await capture.stop().catch(() => {});
      }
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }

  async captureCurrentPage(input: LiveCaptureInput = {}): Promise<LiveSearchResult> {
    if (!this.win || this.win.isDestroyed()) {
      return {
        status: 'error',
        platform: input.platform || this.activePlatform,
        jobs: [],
        enrichedCount: 0,
        message: '采集浏览窗尚未打开，请先点击「打开登录 / 浏览窗」。',
        warnings: [],
      };
    }

    this.abortSearch();
    const controller = new AbortController();
    this.abortController = controller;
    const { signal } = controller;

    const currentUrl = this.win.webContents.getURL();
    const detected = detectPlatformFromUrl(currentUrl) ?? input.platform ?? this.activePlatform;
    const adapter = resolveAdapter(detected, { baseUrl: input.customBaseUrl });
    const enrichDetails = input.enrichDetails !== false;

    let capture: PassiveApiCaptureController | null = null;
    try {
      const preferDetail = adapter.isDetailPageUrl?.(currentUrl) ?? false;
      if (enrichDetails && !preferDetail) {
        capture = await attachPassiveApiCapture(this.win, adapter);
      }

      let jobs: LiveJobRecord[] = [];
      let snap: DomExtractPayload = { jobs: [] };

      if (preferDetail) {
        const detailSnap = (await this.win.webContents.executeJavaScript(
          adapter.detailPageExtractionScript(),
          true,
        )) as DomExtractPayload;
        if (detectChallengeText(detailSnap?.title ?? '', detailSnap?.url ?? currentUrl, detailSnap?.bodySample ?? '')) {
          this.win.focus();
          return {
            status: 'challenge',
            platform: adapter.id,
            jobs: [],
            enrichedCount: 0,
            message: `${adapter.name} 当前页面存在安全验证，请先在浏览窗中完成验证。`,
            warnings: [],
          };
        }
        jobs = detailSnap?.jobs ?? [];
      }

      if (jobs.length === 0) {
        snap = (await this.win.webContents.executeJavaScript(
          adapter.listExtractionScript(),
          true,
        )) as DomExtractPayload;
        if (detectChallengeText(snap?.title ?? '', snap?.url ?? currentUrl, snap?.bodySample ?? '')) {
          this.win.focus();
          return {
            status: 'challenge',
            platform: adapter.id,
            jobs: [],
            enrichedCount: 0,
            message: `${adapter.name} 当前页面存在安全验证，请先在浏览窗中完成验证。`,
            warnings: [],
          };
        }
        jobs = snap?.jobs ?? [];
      }

      if (jobs.length === 0 && !preferDetail) {
        const detailSnap = (await this.win.webContents.executeJavaScript(
          adapter.detailPageExtractionScript(),
          true,
        )) as DomExtractPayload;
        jobs = detailSnap?.jobs ?? [];
      }

      if (jobs.length === 0) {
        return {
          status: 'error',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: '当前浏览页未识别到岗位列表或岗位详情，请打开岗位搜索页或详情页后再抓。',
          warnings: [],
        };
      }

      let enrichedCount = jobs.filter((j) => Boolean(j.jd && j.jd.trim().length > 20)).length;
      let warnings: string[] = [];
      let status: LiveSearchResult['status'] = 'ok';
      if (enrichDetails && jobs.some((j) => !j.jd || j.jd.length < 40)) {
        const res = await this.enrichCollectedJobs(
          this.win,
          adapter,
          jobs.slice(0, 30),
          signal,
          capture ?? undefined,
        );
        enrichedCount = res.enrichedCount;
        warnings = res.warnings;
        if (res.haltedBy === 'challenge') status = 'challenge';
        else if (res.haltedBy === 'circuit_broken') status = 'circuit_broken';
      }

      this.emitProgress({
        phase: 'done',
        platform: adapter.id,
        message: `已抓取当前页面 ${jobs.length} 个岗位（含完整详情 ${enrichedCount} 个）`,
        collected: jobs.length,
        enriched: enrichedCount,
        total: jobs.length,
      });

      return {
        status,
        platform: adapter.id,
        jobs: jobs.slice(0, 30),
        enrichedCount,
        message: `从当前浏览页抓取了 ${jobs.length} 个岗位（补齐完整 JD ${enrichedCount} 个）`,
        warnings,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          status: 'aborted',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: '已停止抓取。',
          warnings: [],
        };
      }
      return {
        status: 'error',
        platform: adapter.id,
        jobs: [],
        enrichedCount: 0,
        message: err instanceof Error ? err.message : String(err),
        warnings: [],
      };
    } finally {
      if (capture) {
        await capture.stop().catch(() => {});
      }
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }

  async executeDeliveryTask(req: ElectronDeliveryRequest): Promise<ElectronDeliveryResult> {
    if (!/^https?:\/\//i.test(req.url)) {
      return {
        outcome: 'failed',
        faultCode: 'missing_url',
        faultScope: 'task',
        message: '该岗位缺少原始链接，无法打开投递页面',
      };
    }

    const adapter = resolveAdapter(req.platform);
    this.activePlatform = adapter.id;
    const win = this.ensureWindow(adapter);
    if (win.isMinimized()) win.restore();
    win.show();

    const controller = new AbortController();
    this.abortController = controller;
    try {
      await this.loadUrl(win, req.url, controller.signal, 20000);
      await sleepAbortable(1800, controller.signal);

      const pageCheck = (await win.webContents.executeJavaScript(
        `({ title: document.title, url: location.href, bodySample: (document.body?.innerText || '').slice(0, 6000) })`,
        true,
      )) as { title?: string; url?: string; bodySample?: string };

      if (detectChallengeText(pageCheck?.title ?? '', pageCheck?.url ?? req.url, pageCheck?.bodySample ?? '')) {
        win.focus();
        return {
          outcome: 'paused_challenge',
          faultCode: 'challenge',
          faultScope: 'queue',
          message: '检测到平台安全验证，已暂停整批队列，请在浏览窗完成验证后继续',
        };
      }

      const raw = (await win.webContents.executeJavaScript(buildDeliveryScript(req), true)) as {
        outcome?: ElectronDeliveryResult['outcome'];
        deliveryAction?: ElectronDeliveryResult['deliveryAction'];
        faultCode?: string;
        message?: string;
      } | null;

      const outcome = raw?.outcome ?? 'failed';
      const faultCode = raw?.faultCode;
      const faultScope = classifyDeliveryFault(outcome, faultCode);
      if (
        outcome === 'awaiting_confirm' ||
        outcome === 'paused_challenge' ||
        faultCode === 'login_required'
      ) {
        win.focus();
      }

      return {
        outcome,
        ...(raw?.deliveryAction ? { deliveryAction: raw.deliveryAction } : {}),
        faultCode,
        faultScope,
        message: raw?.message ?? '执行完成',
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          outcome: 'skipped',
          faultCode: 'aborted',
          faultScope: 'queue',
          message: '已手动停止队列执行',
        };
      }
      return {
        outcome: 'failed',
        faultCode: 'execution_error',
        faultScope: 'task',
        message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }

  dispose(): void {
    this.abortSearch();
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }
}
