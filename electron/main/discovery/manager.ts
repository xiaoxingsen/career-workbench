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
import { detectChallengeText, detectPlatformFromUrl, websiteUserAgent } from './utils';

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
  ): Promise<{
    enrichedCount: number;
    haltedBy: 'challenge' | 'circuit_broken' | null;
    warnings: string[];
  }> {
    if (!adapter.enrichDetailScript || jobs.length === 0) {
      return { enrichedCount: 0, haltedBy: null, warnings: [] };
    }

    let enrichedCount = 0;
    let consecutiveFailures = 0;
    const warnings: string[] = [];

    for (let i = 0; i < jobs.length; i++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const job = jobs[i];
      if ((job.jd && job.jd.length > 40) || !job.url) continue;

      this.emitProgress({
        phase: 'enriching',
        platform: adapter.id,
        message: `正在补齐岗位详情（${i + 1}/${jobs.length}）：${job.company} · ${job.title}`,
        collected: jobs.length,
        enriched: enrichedCount,
        total: jobs.length,
      });

      await sleepAbortable(randomDelayMs(1100, 2200), signal);

      try {
        const script = adapter.enrichDetailScript(job.url);
        if (script === 'null') continue;
        const res = (await win.webContents.executeJavaScript(script, true)) as Record<string, unknown> | null;
        if (!res) {
          consecutiveFailures += 1;
        } else if (res.errorCode === 35 || res.errorCode === 36 || res.errorCode === 37) {
          warnings.push('平台返回安全验证或登录校验提示，已立即暂停详情补齐并保留已抓到的岗位卡片。');
          return { enrichedCount, haltedBy: 'challenge', warnings };
        } else if (typeof res.errorCode === 'number') {
          consecutiveFailures += 1;
        } else if (typeof res.html === 'string' && adapter.parseDetailHtml) {
          if (detectChallengeText('', job.url, res.html.slice(0, 4000))) {
            warnings.push('详情请求触发人机验证，已立即暂停并保留已抓到的岗位卡片。');
            return { enrichedCount, haltedBy: 'challenge', warnings };
          }
          const parsed = adapter.parseDetailHtml(res.html);
          if (parsed) {
            if (parsed.jd) job.jd = parsed.jd;
            if (parsed.hrName && !job.hrName) job.hrName = parsed.hrName;
            if (parsed.salary && !job.salary) job.salary = parsed.salary;
            if (parsed.company && job.company === '未标注公司') job.company = parsed.company;
            enrichedCount += 1;
            consecutiveFailures = 0;
          } else {
            consecutiveFailures += 1;
          }
        } else if (typeof res.jd === 'string') {
          if (res.jd) job.jd = res.jd;
          if (typeof res.hrActive === 'string' && res.hrActive) job.hrActive = res.hrActive;
          if (typeof res.hrName === 'string' && res.hrName && !job.hrName) job.hrName = res.hrName;
          if (typeof res.salary === 'string' && res.salary && !job.salary) job.salary = res.salary;
          if (typeof res.experience === 'string' && res.experience && !job.experience) job.experience = res.experience;
          if (typeof res.education === 'string' && res.education && !job.education) job.education = res.education;
          if (res.jd) {
            enrichedCount += 1;
            consecutiveFailures = 0;
          } else {
            consecutiveFailures += 1;
          }
        } else {
          consecutiveFailures += 1;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        consecutiveFailures += 1;
      }

      if (consecutiveFailures >= 4) {
        warnings.push('连续 4 次详情拉取失败，已触发熔断保护，保留当前已采集岗位卡片。');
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

    try {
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

      this.emitProgress({
        phase: 'extracting',
        platform: adapter.id,
        message: `正在读取 ${adapter.name} 岗位列表…`,
        collected: 0,
        enriched: 0,
      });

      let snap = await this.extractListWithWait(win, adapter, signal);
      if (detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')) {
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
          if (!collectedMap.has(key)) {
            collectedMap.set(key, item);
          }
        }
      };
      pushJobs(snap.jobs ?? []);

      if (collectedMap.size === 0 && (snap.hasLoginPrompt || /login|passport/i.test(snap.url ?? ''))) {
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
        if (detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')) {
          win.focus();
          break;
        }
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

      let enrichedCount = 0;
      let warnings: string[] = [];
      let status: LiveSearchResult['status'] = 'ok';
      if (enrichDetails) {
        const enrichRes = await this.enrichCollectedJobs(win, adapter, jobs, signal);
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

    try {
      let snap = (await this.win.webContents.executeJavaScript(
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

      let jobs = snap?.jobs ?? [];
      if (jobs.length === 0) {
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

      let enrichedCount = 0;
      let warnings: string[] = [];
      let status: LiveSearchResult['status'] = 'ok';
      if (enrichDetails && jobs.some((j) => !j.jd || j.jd.length < 40)) {
        const res = await this.enrichCollectedJobs(this.win, adapter, jobs.slice(0, 30), signal);
        enrichedCount = res.enrichedCount;
        warnings = res.warnings;
        if (res.haltedBy === 'challenge') status = 'challenge';
        else if (res.haltedBy === 'circuit_broken') status = 'circuit_broken';
      }

      this.emitProgress({
        phase: 'done',
        platform: adapter.id,
        message: `已抓取当前页面 ${jobs.length} 个岗位`,
        collected: jobs.length,
        enriched: enrichedCount,
        total: jobs.length,
      });

      return {
        status,
        platform: adapter.id,
        jobs: jobs.slice(0, 30),
        enrichedCount,
        message: `从当前浏览页抓取了 ${jobs.length} 个岗位`,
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
