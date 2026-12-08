import { join } from 'node:path';
import { BrowserWindow, session, WebContentsView, type WebContents } from 'electron';
import { resolveAdapter } from './adapters/registry';
import { buildDiscoveryChromeHtml } from './browser-chrome';
import {
  buildDeliveryScript,
  classifyDeliveryFault,
  type ElectronDeliveryRequest,
  type ElectronDeliveryResult,
} from './delivery-scripts';
import { TabbedBrowser } from './tabbed-browser';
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

export function isWindowAlive(win: BrowserWindow | null | undefined): win is BrowserWindow {
  if (!win) return false;
  try {
    return !win.isDestroyed() && Boolean(win.webContents) && !win.webContents.isDestroyed();
  } catch {
    return false;
  }
}

export function isWebContentsAlive(wc: WebContents | null | undefined): wc is WebContents {
  if (!wc) return false;
  try {
    return !wc.isDestroyed();
  } catch {
    return false;
  }
}

export function isDestroyedWindowError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /Object has been destroyed|Render frame was disposed|WebContents.*destroyed|Target closed/i.test(
    msg,
  );
}

function safeFocusWindow(win: BrowserWindow | null | undefined): void {
  if (!isWindowAlive(win)) return;
  try {
    win.focus();
  } catch {
    // Ignore focus error if window closed concurrently
  }
}

async function safeExecuteJs<T>(win: BrowserWindow, wc: WebContents, script: string): Promise<T> {
  if (!isWindowAlive(win) || !isWebContentsAlive(wc)) {
    throw new DOMException('Aborted', 'AbortError');
  }
  try {
    return (await wc.executeJavaScript(script, true)) as T;
  } catch (err) {
    if (isDestroyedWindowError(err) || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
      throw new DOMException('Aborted', 'AbortError');
    }
    throw err;
  }
}

async function renderWindowStatusCard(
  win: BrowserWindow,
  wc: WebContents,
  opts: {
    title: string;
    detail: string;
    targetUrl?: string;
    isError?: boolean;
  },
): Promise<void> {
  if (!isWindowAlive(win) || !isWebContentsAlive(wc)) return;

  const retryUrl = opts.targetUrl && /^https?:\/\//i.test(opts.targetUrl) ? opts.targetUrl : '';
  try {
    const currentUrl = wc.getURL();
    if (currentUrl !== 'about:blank') {
      await wc.loadURL('about:blank').catch(() => {});
    }
    if (!isWindowAlive(win) || !isWebContentsAlive(wc)) return;
    await wc.executeJavaScript(
      `(() => {
        const title = ${JSON.stringify(opts.title)};
        const detail = ${JSON.stringify(opts.detail)};
        const retryUrl = ${JSON.stringify(retryUrl)};
        const isError = ${JSON.stringify(Boolean(opts.isError))};
        document.title = title;
        document.body.style.margin = '0';
        document.body.style.fontFamily = '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
        document.body.style.background = '#f8fafc';
        document.body.style.color = '#0f172a';
        document.body.innerHTML = '';

        const wrap = document.createElement('div');
        wrap.style.cssText = 'min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;';

        const card = document.createElement('div');
        card.style.cssText = 'max-width:520px;width:100%;background:#ffffff;border:1px solid ' + (isError ? '#fecaca' : '#e2e8f0') + ';border-radius:16px;padding:24px;box-shadow:0 4px 20px rgba(15,23,42,0.06);';

        const h1 = document.createElement('h1');
        h1.textContent = title;
        h1.style.cssText = 'margin:0 0 12px;font-size:18px;font-weight:600;color:' + (isError ? '#b91c1c' : '#0f172a') + ';';

        const p = document.createElement('pre');
        p.textContent = detail;
        p.style.cssText = 'margin:0;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:13px;line-height:1.6;color:#475569;';

        card.appendChild(h1);
        card.appendChild(p);

        if (retryUrl) {
          const actions = document.createElement('div');
          actions.style.cssText = 'margin-top:18px;display:flex;gap:10px;align-items:center;';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = '重新加载页面';
          btn.style.cssText = 'background:#0f172a;color:#ffffff;border:none;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:500;cursor:pointer;';
          btn.addEventListener('click', () => {
            location.href = retryUrl;
          });
          actions.appendChild(btn);
          card.appendChild(actions);
        }

        wrap.appendChild(card);
        document.body.appendChild(wrap);
      })()`,
      true,
    );
  } catch {
    // Best-effort status card; never throw if window closed concurrently
  }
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

export class DiscoveryManager {
  private win: BrowserWindow | null = null;
  private tabbedBrowser: TabbedBrowser | null = null;
  private activePlatform = 'boss';
  private abortController: AbortController | null = null;
  private activeLoadUrlDepth = 0;
  private suppressPopupNavigation = false;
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

  private getActiveWebContents(): WebContents | null {
    if (this.tabbedBrowser) {
      return this.tabbedBrowser.getActiveWebContents();
    }
    return isWindowAlive(this.win) ? this.win.webContents : null;
  }

  private ensureWindow(adapter: LiveDiscoveryAdapter): BrowserWindow {
    if (isWindowAlive(this.win)) {
      try {
        if (!this.tabbedBrowser) {
          this.win.setTitle(`岗位采集浏览窗 · ${adapter.name}`);
        }
      } catch {}
      return this.win;
    }
    this.tabbedBrowser?.dispose();
    this.tabbedBrowser = null;
    this.win = null;

    const ses = this.getSession();
    let supportsTabs = false;
    try {
      supportsTabs = typeof WebContentsView === 'function';
    } catch {
      supportsTabs = false;
    }

    if (supportsTabs) {
      const created = new BrowserWindow({
        width: 1180,
        height: 820,
        minWidth: 820,
        minHeight: 580,
        show: true,
        backgroundColor: '#f8fafc',
        autoHideMenuBar: true,
        title: `岗位采集浏览器 · ${adapter.name}`,
        webPreferences: {
          preload: join(__dirname, '..', 'preload', 'discovery-browser.js'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      });
      created.removeMenu();
      void created
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildDiscoveryChromeHtml())}`)
        .catch(() => {});

      const browser = new TabbedBrowser({
        win: created,
        partition: DISCOVERY_PARTITION,
        isSuppressPopupNavigation: () => this.suppressPopupNavigation,
        isLoadingUrl: () => this.activeLoadUrlDepth > 0,
        onIdleLoadError: (wc, code, desc, failedUrl) => {
          console.error(`[discovery] idle main-frame load failed (${code}): ${desc} url=${failedUrl}`);
          void renderWindowStatusCard(created, wc, {
            title: '招聘页面加载失败',
            detail: `页面加载失败（${code}: ${desc || '网络或连接异常'}）\n目标地址：${failedUrl}`,
            targetUrl: failedUrl,
            isError: true,
          });
        },
        onIdleRenderGone: (wc, reason) => {
          console.error('[discovery] renderer process gone:', reason);
          const failedUrl = (() => {
            try {
              return isWebContentsAlive(wc) ? wc.getURL() : '';
            } catch {
              return '';
            }
          })();
          void renderWindowStatusCard(created, wc, {
            title: '浏览窗页面渲染中断',
            detail: `采集浏览窗渲染进程异常退出（${reason}），请点击下方按钮重试。`,
            targetUrl: /^https?:\/\//i.test(failedUrl) ? failedUrl : undefined,
            isError: true,
          });
        },
      });
      browser.createTab('about:blank', { activate: true });

      created.on('closed', () => {
        if (this.win === created) {
          this.win = null;
        }
        try {
          this.tabbedBrowser?.dispose();
          this.tabbedBrowser = null;
        } catch {}
        try {
          this.abortSearch();
        } catch {
          // Never allow abort cleanup to throw inside BrowserWindow 'closed'
        }
      });

      void ses;
      this.win = created;
      this.tabbedBrowser = browser;
      return created;
    }

    const created = new BrowserWindow({
      width: 1100,
      height: 780,
      minWidth: 760,
      minHeight: 540,
      show: true,
      backgroundColor: '#f8fafc',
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

    // Keep target=_blank job detail links inside the same controlled discovery window,
    // except during automated list-card enrichment where clicking a card must not navigate away.
    wc.setWindowOpenHandler(({ url }) => {
      if (this.suppressPopupNavigation) {
        return { action: 'deny' };
      }
      if (/^https?:\/\//i.test(url) && isWindowAlive(created)) {
        void wc.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url) && url !== 'about:blank') {
        event.preventDefault();
        return;
      }
      if (this.suppressPopupNavigation) {
        let cur = '';
        try {
          cur = wc.getURL() || '';
        } catch {
          cur = '';
        }
        const onDetail = /\/job_detail\/|\/job\/\d+\.shtml/i.test(cur);
        const targetDetail = /\/job_detail\/|\/job\/\d+\.shtml/i.test(url);
        if (!onDetail && targetDetail) {
          event.preventDefault();
        }
      }
    });
    wc.on('will-attach-webview', (event) => {
      event.preventDefault();
    });

    // Surface idle navigation errors / renderer crashes cleanly instead of leaving a white window
    wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || this.activeLoadUrlDepth > 0) return;
      if (!failedUrl || failedUrl === 'about:blank') return;
      console.error(`[discovery] idle main-frame load failed (${code}): ${desc} url=${failedUrl}`);
      void renderWindowStatusCard(created, wc, {
        title: '招聘页面加载失败',
        detail: `页面加载失败（${code}: ${desc || '网络或连接异常'}）\n目标地址：${failedUrl}`,
        targetUrl: failedUrl,
        isError: true,
      });
    });

    wc.on('render-process-gone', (_e, details) => {
      if (this.activeLoadUrlDepth > 0) return;
      console.error('[discovery] renderer process gone:', details?.reason);
      const failedUrl = (() => {
        try {
          return isWindowAlive(created) ? created.webContents.getURL() : '';
        } catch {
          return '';
        }
      })();
      void renderWindowStatusCard(created, wc, {
        title: '浏览窗页面渲染中断',
        detail: `采集浏览窗渲染进程异常退出（${details?.reason || 'unknown'}），请点击下方按钮重试。`,
        targetUrl: /^https?:\/\//i.test(failedUrl) ? failedUrl : undefined,
        isError: true,
      });
    });

    created.on('closed', () => {
      if (this.win === created) {
        this.win = null;
      }
      try {
        this.abortSearch();
      } catch {
        // Never allow abort cleanup to throw inside BrowserWindow 'closed'
      }
    });

    // Keep session warm across runs; partition persists under userData/Partitions/career-discovery
    void ses;
    this.win = created;
    return created;
  }

  private async loadUrl(
    win: BrowserWindow,
    wc: WebContents,
    url: string,
    signal: AbortSignal,
    timeoutMs = 20000,
  ): Promise<void> {
    if (signal.aborted || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
      throw new DOMException('Aborted', 'AbortError');
    }
    this.activeLoadUrlDepth += 1;
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let domSettleTimer: ReturnType<typeof setTimeout> | null = null;

        const cleanup = () => {
          clearTimeout(timer);
          if (domSettleTimer) {
            clearTimeout(domSettleTimer);
            domSettleTimer = null;
          }
          signal.removeEventListener('abort', onAbort);
          try {
            if (!win.isDestroyed()) {
              win.removeListener('closed', onClosed);
            }
          } catch {}
          if (isWebContentsAlive(wc)) {
            try {
              wc.removeListener('did-finish-load', onLoad);
              wc.removeListener('dom-ready', onDomReady);
              wc.removeListener('did-fail-load', onFail);
              wc.removeListener('render-process-gone', onGone);
            } catch {}
          }
        };

        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          cleanup();
          fn();
        };

        const isTargetLoaded = () => {
          if (!isWindowAlive(win) || !isWebContentsAlive(wc)) return false;
          let current = '';
          try {
            current = wc.getURL() || '';
          } catch {
            return false;
          }
          if (url === 'about:blank') return current === 'about:blank';
          return Boolean(current && current !== 'about:blank');
        };

        const onLoad = () => {
          if (!isTargetLoaded()) return;
          done(resolve);
        };

        const onDomReady = () => {
          if (settled || domSettleTimer || !isTargetLoaded()) return;
          // Allow slow third-party beacons to finish without holding loadUrl for the full timeout
          domSettleTimer = setTimeout(() => {
            if (isWindowAlive(win) && isWebContentsAlive(wc)) {
              done(resolve);
            } else {
              done(() => reject(new DOMException('Aborted', 'AbortError')));
            }
          }, 3500);
        };

        const onFail = (
          _e: unknown,
          code: number,
          desc: string,
          failedUrl: string,
          isMainFrame: boolean,
        ) => {
          // -3 = ERR_ABORTED (normal on redirect/cancel)
          if (!isMainFrame || code === -3) return;
          const msg = `页面加载失败（${code}: ${desc || '网络或连接异常'}）`;
          done(() => reject(new Error(msg)));
          void renderWindowStatusCard(win, wc, {
            title: '招聘页面加载失败',
            detail: `${msg}\n目标地址：${failedUrl || url}`,
            targetUrl: url,
            isError: true,
          });
        };

        const onGone = (_e: unknown, details?: { reason?: string }) => {
          const msg = `采集浏览窗渲染进程异常退出（${details?.reason || 'unknown'}）`;
          done(() => reject(new Error(msg)));
          void renderWindowStatusCard(win, wc, {
            title: '浏览窗页面渲染中断',
            detail: msg,
            targetUrl: url,
            isError: true,
          });
        };

        const onClosed = () => {
          done(() => reject(new DOMException('Aborted', 'AbortError')));
        };

        const onAbort = () => {
          done(() => reject(new DOMException('Aborted', 'AbortError')));
        };

        const timer = setTimeout(() => {
          if (isTargetLoaded()) {
            done(resolve);
          } else {
            const sec = Math.max(1, Math.round(timeoutMs / 1000));
            done(() => reject(new Error(`页面加载超时（>${sec}s），目标网址未响应`)));
            void renderWindowStatusCard(win, wc, {
              title: '招聘页面加载超时',
              detail: `在 ${sec} 秒内未收到页面响应，请检查网络连接、代理设置或登录状态后重试。\n目标地址：${url}`,
              targetUrl: url,
              isError: true,
            });
          }
        }, timeoutMs);

        signal.addEventListener('abort', onAbort, { once: true });
        win.once('closed', onClosed);
        wc.on('did-finish-load', onLoad);
        wc.on('dom-ready', onDomReady);
        wc.on('did-fail-load', onFail);
        wc.once('render-process-gone', onGone);

        try {
          void wc.loadURL(url).catch((err) => {
            // Ignore ERR_ABORTED from redirect chains
            if (String(err).includes('ERR_ABORTED')) return;
            if (isDestroyedWindowError(err) || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
              done(() => reject(new DOMException('Aborted', 'AbortError')));
              return;
            }
            const msg = err instanceof Error ? err.message : String(err);
            done(() => reject(new Error(`页面加载失败（${msg}）`)));
            void renderWindowStatusCard(win, wc, {
              title: '招聘页面加载失败',
              detail: `${msg}\n目标地址：${url}`,
              targetUrl: url,
              isError: true,
            });
          });
        } catch (err) {
          if (isDestroyedWindowError(err) || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
            done(() => reject(new DOMException('Aborted', 'AbortError')));
          } else {
            done(() => reject(err));
          }
        }
      });
    } finally {
      this.activeLoadUrlDepth = Math.max(0, this.activeLoadUrlDepth - 1);
    }
  }

  async getSessionStatus(platforms: string[]): Promise<PlatformSessionInfo[]> {
    const ses = this.getSession();
    const windowOpen = isWindowAlive(this.win);
    let currentUrl: string | undefined;
    const wc = this.getActiveWebContents();
    if (windowOpen && wc && isWebContentsAlive(wc)) {
      try {
        currentUrl = wc.getURL();
      } catch {
        currentUrl = undefined;
      }
    }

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
    this.abortSearch();
    const controller = new AbortController();
    this.abortController = controller;

    const adapter = resolveAdapter(input.platform, { baseUrl: input.url });
    this.activePlatform = adapter.id;
    const win = this.ensureWindow(adapter);
    if (isWindowAlive(win)) {
      if (win.isMinimized()) win.restore();
      win.show();
      safeFocusWindow(win);
    }

    const target = input.url || adapter.loginUrl;
    let loadError: string | undefined;
    let wc = this.getActiveWebContents();
    let shouldLoad = Boolean(target);

    if (this.tabbedBrowser && target) {
      const picked = this.tabbedBrowser.openOrFocusPlatformTab(target, adapter.domains);
      wc = picked.wc;
      shouldLoad = Boolean(input.url) || !picked.alreadyOnTarget;
    }

    if (target && shouldLoad && wc && isWebContentsAlive(wc)) {
      try {
        await this.loadUrl(win, wc, target, controller.signal, 18000);
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError') && !isDestroyedWindowError(err)) {
          loadError = err instanceof Error ? err.message : String(err);
        }
      } finally {
        if (this.abortController === controller) {
          this.abortController = null;
        }
      }
    } else if (this.abortController === controller) {
      this.abortController = null;
    }

    const [status] = await this.getSessionStatus([adapter.id]);
    return loadError ? { ...status, loadError } : status;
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
    const prev = this.abortController;
    this.abortController = null;
    if (!prev) return;
    try {
      prev.abort();
    } catch {
      // Never throw during abort cleanup
    }
  }

  private async extractListWithWait(
    win: BrowserWindow,
    wc: WebContents,
    adapter: LiveDiscoveryAdapter,
    signal: AbortSignal,
    maxWaitMs = 6500,
  ): Promise<DomExtractPayload> {
    const deadline = Date.now() + maxWaitMs;
    let last: DomExtractPayload = { jobs: [] };

    while (Date.now() < deadline) {
      if (signal.aborted || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const snapshot = await safeExecuteJs<DomExtractPayload>(win, wc, adapter.listExtractionScript());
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
    wc: WebContents,
    adapter: LiveDiscoveryAdapter,
    jobs: LiveJobRecord[],
    signal: AbortSignal,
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

    this.suppressPopupNavigation = true;
    try {
    for (let i = 0; i < jobs.length; i++) {
      if (signal.aborted || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const job = jobs[i];

      if (job.jd && job.jd.trim().length > 40 && Boolean(job.salary?.trim())) {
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

      // Step A: For split-pane search pages (e.g., BOSS), gently click visible card and read rendered detail
      let currentUrl = '';
      try {
        currentUrl = isWebContentsAlive(wc) ? wc.getURL() : '';
      } catch {
        currentUrl = '';
      }
      const onListPage = !(adapter.isDetailPageUrl?.(currentUrl) ?? false);
      if (
        onListPage &&
        adapter.selectCardForInlineDetailScript &&
        adapter.readInlineDetailScript
      ) {
        await sleepAbortable(randomDelayMs(900, 1500), signal);
        try {
          const selectRes = await safeExecuteJs<{ clicked?: boolean } | null>(
            win,
            wc,
            adapter.selectCardForInlineDetailScript(job),
          );

          if (selectRes?.clicked) {
            const pollDeadline = Date.now() + 2800;
            while (Date.now() < pollDeadline) {
              if (signal.aborted || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
                throw new DOMException('Aborted', 'AbortError');
              }
              await sleepAbortable(350, signal);

              const inlineRes = await safeExecuteJs<{
                matched?: boolean;
                jd?: string;
                salary?: string;
                city?: string;
                company?: string;
                experience?: string;
                education?: string;
                hrName?: string;
                hrActive?: string;
              } | null>(
                win,
                wc,
                adapter.readInlineDetailScript({
                  previousJd: lastInlineJd,
                  expectedTitle: job.title,
                  expectedId: job.externalId,
                }),
              );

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
          if (isDestroyedWindowError(err) || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
            throw new DOMException('Aborted', 'AbortError');
          }
          lastFailureReason = err instanceof Error ? err.message : '页面分栏详情读取异常';
        }
      }

      // If split-pane gave JD but DOM salary was PUA-obfuscated, try best-effort card API backfill
      if (
        enrichedThisJob &&
        (!job.salary || job.sourceMeta?.salaryObfuscated) &&
        adapter.enrichDetailScript &&
        job.url
      ) {
        try {
          const cardScript = adapter.enrichDetailScript(job.url, job);
          if (cardScript !== 'null') {
            const res = await safeExecuteJs<Record<string, unknown> | null>(win, wc, cardScript);
            if (res && (res.errorCode === 35 || res.errorCode === 36 || res.errorCode === 37)) {
              warnings.push('平台返回安全验证或登录校验提示，已立即暂停详情补齐并保留已抓到的岗位卡片。');
              return { enrichedCount, haltedBy: 'challenge', warnings };
            }
            if (res && typeof res.errorCode !== 'number' && !res.html) {
              applyJobPatch(job, res as Partial<LiveJobRecord>);
            }
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
      }

      if (enrichedThisJob) continue;

      // Step B: Fallback to direct detail API/HTML request (with securityId/lid tokens when present)
      if (!adapter.enrichDetailScript || (!job.url && !job.externalId)) {
        consecutiveFailures += 1;
        lastFailureReason = lastFailureReason || '右侧分栏未返回岗位详情';
      } else {
        await sleepAbortable(randomDelayMs(1100, 2000), signal);

        try {
          const script = adapter.enrichDetailScript(job.url || '', job);
          if (script === 'null') {
            consecutiveFailures += 1;
            lastFailureReason = '缺少详情请求标识';
          } else {
            const res = await safeExecuteJs<Record<string, unknown> | null>(win, wc, script);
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
              if (detectChallengeText('', job.url ?? '', res.html.slice(0, 4000))) {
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
          if (isDestroyedWindowError(err) || !isWindowAlive(win) || !isWebContentsAlive(wc)) {
            throw new DOMException('Aborted', 'AbortError');
          }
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
    } finally {
      this.suppressPopupNavigation = false;
    }
  }

  async runSearch(input: LiveSearchInput): Promise<LiveSearchResult> {
    this.abortSearch();
    const controller = new AbortController();
    this.abortController = controller;
    const { signal } = controller;

    const adapter = resolveAdapter(input.platform, { baseUrl: input.customBaseUrl });
    this.activePlatform = adapter.id;
    const maxCount = Math.min(Math.max(1, Number(input.maxCount) || 15), 100);
    const enrichDetails = input.enrichDetails !== false;

    const win = this.ensureWindow(adapter);
    if (isWindowAlive(win)) {
      if (win.isMinimized()) win.restore();
      win.show();
    }

    if (!adapter.supportsKeywordSearch) {
      const target = input.customBaseUrl || adapter.loginUrl;
      const wc = this.tabbedBrowser
        ? this.tabbedBrowser.openOrFocusPlatformTab(target, adapter.domains).wc
        : this.getActiveWebContents();
      if (!wc || !isWebContentsAlive(wc)) {
        return {
          status: 'aborted',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: '采集浏览窗已关闭。',
          warnings: [],
        };
      }
      this.emitProgress({
        phase: 'opening',
        platform: adapter.id,
        message: `正在打开 ${adapter.name}，请在弹出的浏览窗中登录并搜索目标岗位后点击「抓取当前浏览页」`,
        collected: 0,
        enriched: 0,
      });
      try {
        await this.loadUrl(win, wc, target, signal);
        safeFocusWindow(win);
        return {
          status: 'ok',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: `已打开 ${adapter.name} 浏览窗；该平台请手动搜岗后点击「抓取当前浏览页」导入岗位。`,
          warnings: [],
        };
      } catch (err) {
        if ((err instanceof DOMException && err.name === 'AbortError') || isDestroyedWindowError(err) || !isWindowAlive(win)) {
          return {
            status: 'aborted',
            platform: adapter.id,
            jobs: [],
            enrichedCount: 0,
            message: '采集浏览窗已关闭或已手动停止实时采集。',
            warnings: [],
          };
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.emitProgress({
          phase: 'error',
          platform: adapter.id,
          message: `打开页面失败：${msg}`,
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

    try {
      const searchUrl = adapter.buildSearchUrl({
        keyword: input.keyword,
        city: input.city,
        filters: input.filters,
      });
      const wc = this.tabbedBrowser
        ? this.tabbedBrowser.openOrFocusPlatformTab(searchUrl, adapter.domains).wc
        : this.getActiveWebContents();
      if (!wc || !isWebContentsAlive(wc)) {
        throw new DOMException('Aborted', 'AbortError');
      }

      this.emitProgress({
        phase: 'loading',
        platform: adapter.id,
        message: `正在打开 ${adapter.name} 搜索「${input.keyword}」…`,
        collected: 0,
        enriched: 0,
      });
      await this.loadUrl(win, wc, searchUrl, signal);
      await sleepAbortable(1600, signal);

      this.emitProgress({
        phase: 'extracting',
        platform: adapter.id,
        message: `正在读取 ${adapter.name} 岗位列表…`,
        collected: 0,
        enriched: 0,
      });

      let snap = await this.extractListWithWait(win, wc, adapter, signal);

      if (detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')) {
        safeFocusWindow(win);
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
      pushJobs(snap.jobs ?? []);

      if (
        collectedMap.size === 0 &&
        (snap.hasLoginPrompt || /login|passport/i.test(snap.url ?? ''))
      ) {
        safeFocusWindow(win);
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

      let preEnrichedCount = 0;
      const preEnrichWarnings: string[] = [];
      let preEnrichHaltedBy: 'challenge' | 'circuit_broken' | null = null;

      // Scroll virtualized/infinite containers & paginate next pages until reaching maxCount
      const maxScrollRounds = Math.min(18, Math.max(3, Math.ceil(maxCount / 6)));
      let stagnantRounds = 0;
      this.suppressPopupNavigation = true;
      try {
        for (let round = 0; round < maxScrollRounds && collectedMap.size < maxCount && collectedMap.size > 0; round++) {
          const beforeSize = collectedMap.size;
          const scrollRes = await safeExecuteJs<{ scrolled?: boolean } | null>(
            win,
            wc,
            `(() => {
              let scrolled = false;
              const step = Math.max(480, Math.floor(window.innerHeight * 0.9));
              const beforeWinY = window.scrollY;
              window.scrollBy(0, step);
              if (window.scrollY > beforeWinY + 2) scrolled = true;

              const cardSel = 'li.job-card-box, .job-card-box, .job-card-wrap, .job-card-wrapper, div[class*="jobCardPcContainer"], .job-card, .job-card-item, a[href*="/job_detail/"], a[href*="/job/"]';
              const cards = Array.from(document.querySelectorAll(cardSel));
              const lastCard = cards[cards.length - 1];
              if (lastCard && typeof lastCard.scrollIntoView === 'function') {
                lastCard.scrollIntoView({ block: 'end', behavior: 'instant' });
              }

              const boxes = new Set();
              const addBox = (el) => {
                if (el && el.nodeType === 1 && el !== document.documentElement && el !== document.body) {
                  boxes.add(el);
                }
              };
              if (lastCard) {
                let p = lastCard.parentElement;
                while (p) { addBox(p); p = p.parentElement; }
              }
              document.querySelectorAll('.job-list-container, .rec-job-list, .card-area, .job-list-box, [class*="job-list"], [class*="left-list-box"], [class*="search-job"]').forEach(addBox);

              boxes.forEach((el) => {
                if (el.scrollHeight > el.clientHeight + 4) {
                  const prevTop = el.scrollTop;
                  const delta = Math.max(step, Math.floor(el.clientHeight * 0.9));
                  el.scrollTop = prevTop + delta;
                  if (el.scrollTop > prevTop + 2) {
                    scrolled = true;
                    el.dispatchEvent(new Event('scroll', { bubbles: true }));
                    el.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, bubbles: true }));
                  }
                }
              });

              return { scrolled };
            })()`,
          );
          await sleepAbortable(randomDelayMs(1100, 1600), signal);
          snap = await this.extractListWithWait(win, wc, adapter, signal, 2500);
          if (detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')) {
            safeFocusWindow(win);
            break;
          }
          pushJobs(snap.jobs ?? []);

          this.emitProgress({
            phase: 'extracting',
            platform: adapter.id,
            message: `已收集 ${Math.min(collectedMap.size, maxCount)} / 目标 ${maxCount} 条岗位卡片…`,
            collected: Math.min(collectedMap.size, maxCount),
            enriched: preEnrichedCount,
            total: maxCount,
          });

          if (collectedMap.size > beforeSize) {
            stagnantRounds = 0;
            continue;
          }

          if (collectedMap.size < maxCount) {
            const hasNext = await safeExecuteJs<{ available?: boolean } | null>(
              win,
              wc,
              `(() => {
                const isEnabled = (el) => {
                  if (!el) return false;
                  const cls = String(el.className || '');
                  if (/disabled/i.test(cls)) return false;
                  if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
                  if (el.hasAttribute && el.hasAttribute('disabled')) return false;
                  const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                  return Boolean(!rect || (rect.width > 0 && rect.height > 0));
                };
                const selectors = [
                  '.options-pages a:not(.disabled) .ui-icon-arrow-right',
                  'a[ka="page-next"]:not(.disabled)',
                  '.ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"]) button, .ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"]) a, .ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"])',
                  '.ui-pager .next:not(.disabled)',
                ];
                for (const sel of selectors) {
                  const found = document.querySelector(sel);
                  const btn = found ? (found.closest('a, button, li') || found) : null;
                  if (isEnabled(btn)) return { available: true };
                }
                const textBtns = Array.from(document.querySelectorAll('a, button'));
                const nextBtn = textBtns.find((el) => {
                  const txt = (el.innerText || el.textContent || '').trim();
                  return (txt === '下一页' || txt === 'Next') && isEnabled(el);
                });
                return { available: Boolean(nextBtn) };
              })()`,
            );

            if (hasNext?.available) {
              // Enrich current page cards before navigating to next page so inline split-pane clicks succeed
              if (enrichDetails && !preEnrichHaltedBy) {
                const batchForPage = Array.from(collectedMap.values())
                  .slice(0, maxCount)
                  .filter((j) => !j.jd || j.jd.trim().length <= 40 || !j.salary?.trim());
                if (batchForPage.length > 0) {
                  const pageEnrich = await this.enrichCollectedJobs(win, wc, adapter, batchForPage, signal);
                  preEnrichedCount += pageEnrich.enrichedCount;
                  if (pageEnrich.warnings.length > 0) {
                    preEnrichWarnings.push(...pageEnrich.warnings);
                  }
                  if (pageEnrich.haltedBy) {
                    preEnrichHaltedBy = pageEnrich.haltedBy;
                    if (preEnrichHaltedBy === 'challenge') {
                      safeFocusWindow(win);
                      break;
                    }
                  }
                }
              }

              const nextClick = await safeExecuteJs<{ clickedNext?: boolean } | null>(
                win,
                wc,
                `(() => {
                  const isEnabled = (el) => {
                    if (!el) return false;
                    const cls = String(el.className || '');
                    if (/disabled/i.test(cls)) return false;
                    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
                    if (el.hasAttribute && el.hasAttribute('disabled')) return false;
                    return true;
                  };
                  const selectors = [
                    '.options-pages a:not(.disabled) .ui-icon-arrow-right',
                    'a[ka="page-next"]:not(.disabled)',
                    '.ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"]) button, .ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"]) a, .ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled="true"])',
                    '.ui-pager .next:not(.disabled)',
                  ];
                  for (const sel of selectors) {
                    const found = document.querySelector(sel);
                    const btn = found ? (found.closest('a, button, li') || found) : null;
                    if (btn && isEnabled(btn)) {
                      if (typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'center' });
                      btn.click();
                      return { clickedNext: true };
                    }
                  }
                  const nextBtn = Array.from(document.querySelectorAll('a, button')).find((el) => {
                    const txt = (el.innerText || el.textContent || '').trim();
                    return (txt === '下一页' || txt === 'Next') && isEnabled(el);
                  });
                  if (nextBtn) {
                    if (typeof nextBtn.scrollIntoView === 'function') nextBtn.scrollIntoView({ block: 'center' });
                    nextBtn.click();
                    return { clickedNext: true };
                  }
                  return { clickedNext: false };
                })()`,
              );

              if (nextClick?.clickedNext) {
                await sleepAbortable(randomDelayMs(1600, 2200), signal);
                snap = await this.extractListWithWait(win, wc, adapter, signal, 4500);
                if (detectChallengeText(snap.title ?? '', snap.url ?? '', snap.bodySample ?? '')) {
                  safeFocusWindow(win);
                  break;
                }
                pushJobs(snap.jobs ?? []);
                if (collectedMap.size > beforeSize) {
                  stagnantRounds = 0;
                  continue;
                }
              }
            }
          }

          if (!scrollRes?.scrolled) {
            stagnantRounds += 1;
            if (stagnantRounds >= 2) break;
          } else {
            stagnantRounds += 1;
            if (stagnantRounds >= 3) break;
          }
        }
      } finally {
        this.suppressPopupNavigation = false;
      }

      const jobs = Array.from(collectedMap.values()).slice(0, maxCount);
      if (jobs.length === 0) {
        safeFocusWindow(win);
        return {
          status: 'login_required',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: `未在当前页面读到岗位卡片。如尚未登录或需滑块验证，请在 ${adapter.name} 浏览窗处理后再试。`,
          warnings: [],
        };
      }

      let enrichedCount = jobs.filter((j) => Boolean(j.jd && j.jd.trim().length > 20 && j.salary?.trim())).length;
      let warnings: string[] = [...preEnrichWarnings];
      let status: LiveSearchResult['status'] =
        preEnrichHaltedBy === 'challenge'
          ? 'challenge'
          : preEnrichHaltedBy === 'circuit_broken'
            ? 'circuit_broken'
            : 'ok';
      if (enrichDetails && preEnrichHaltedBy !== 'challenge') {
        const enrichRes = await this.enrichCollectedJobs(win, wc, adapter, jobs, signal);
        enrichedCount = enrichRes.enrichedCount;
        warnings = Array.from(new Set([...warnings, ...enrichRes.warnings]));
        if (enrichRes.haltedBy === 'challenge') {
          status = 'challenge';
          safeFocusWindow(win);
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
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        isDestroyedWindowError(err) ||
        !isWindowAlive(win)
      ) {
        this.emitProgress({
          phase: 'paused',
          platform: adapter.id,
          message: '采集浏览窗已关闭或已手动停止实时采集。',
          collected: 0,
          enriched: 0,
        });
        return {
          status: 'aborted',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: '采集浏览窗已关闭或已手动停止实时采集。',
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
    const win = this.win;
    const wc = this.getActiveWebContents();
    if (!isWindowAlive(win) || !wc || !isWebContentsAlive(wc)) {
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

    let currentUrl = '';
    try {
      currentUrl = wc.getURL();
    } catch {
      currentUrl = '';
    }
    const detected = detectPlatformFromUrl(currentUrl) ?? input.platform ?? this.activePlatform;
    const adapter = resolveAdapter(detected, { baseUrl: input.customBaseUrl });
    const enrichDetails = input.enrichDetails !== false;

    try {
      const preferDetail = adapter.isDetailPageUrl?.(currentUrl) ?? false;
      let jobs: LiveJobRecord[] = [];
      let snap: DomExtractPayload = { jobs: [] };

      if (preferDetail) {
        const detailSnap = await safeExecuteJs<DomExtractPayload>(
          win,
          wc,
          adapter.detailPageExtractionScript(),
        );
        if (detectChallengeText(detailSnap?.title ?? '', detailSnap?.url ?? currentUrl, detailSnap?.bodySample ?? '')) {
          safeFocusWindow(win);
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
        snap = await safeExecuteJs<DomExtractPayload>(win, wc, adapter.listExtractionScript());
        if (detectChallengeText(snap?.title ?? '', snap?.url ?? currentUrl, snap?.bodySample ?? '')) {
          safeFocusWindow(win);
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
        const detailSnap = await safeExecuteJs<DomExtractPayload>(
          win,
          wc,
          adapter.detailPageExtractionScript(),
        );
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

      const captureMax = Math.min(Math.max(1, Number(input.maxCount) || 50), 100);
      const slicedJobs = jobs.slice(0, captureMax);
      let enrichedCount = slicedJobs.filter((j) => Boolean(j.jd && j.jd.trim().length > 20)).length;
      let warnings: string[] = [];
      let status: LiveSearchResult['status'] = 'ok';
      if (enrichDetails && slicedJobs.some((j) => !j.jd || j.jd.length < 40 || !j.salary)) {
        const res = await this.enrichCollectedJobs(
          win,
          wc,
          adapter,
          slicedJobs,
          signal,
        );
        enrichedCount = res.enrichedCount;
        warnings = res.warnings;
        if (res.haltedBy === 'challenge') status = 'challenge';
        else if (res.haltedBy === 'circuit_broken') status = 'circuit_broken';
      }

      this.emitProgress({
        phase: 'done',
        platform: adapter.id,
        message: `已抓取当前页面 ${slicedJobs.length} 个岗位（含完整详情 ${enrichedCount} 个）`,
        collected: slicedJobs.length,
        enriched: enrichedCount,
        total: slicedJobs.length,
      });

      return {
        status,
        platform: adapter.id,
        jobs: slicedJobs,
        enrichedCount,
        message: `从当前浏览页抓取了 ${slicedJobs.length} 个岗位（补齐完整 JD ${enrichedCount} 个）`,
        warnings,
      };
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        isDestroyedWindowError(err) ||
        !isWindowAlive(win)
      ) {
        return {
          status: 'aborted',
          platform: adapter.id,
          jobs: [],
          enrichedCount: 0,
          message: '采集浏览窗已关闭或已停止抓取。',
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

    this.abortSearch();
    const adapter = resolveAdapter(req.platform);
    this.activePlatform = adapter.id;
    const win = this.ensureWindow(adapter);
    if (isWindowAlive(win)) {
      if (win.isMinimized()) win.restore();
      win.show();
    }
    const wc = this.tabbedBrowser
      ? this.tabbedBrowser.openOrFocusPlatformTab(req.url, adapter.domains).wc
      : this.getActiveWebContents();
    if (!wc || !isWebContentsAlive(wc)) {
      return {
        outcome: 'skipped',
        faultCode: 'aborted',
        faultScope: 'queue',
        message: '采集浏览窗已关闭',
      };
    }

    const controller = new AbortController();
    this.abortController = controller;
    try {
      await this.loadUrl(win, wc, req.url, controller.signal, 20000);
      await sleepAbortable(1800, controller.signal);

      const pageCheck = await safeExecuteJs<{ title?: string; url?: string; bodySample?: string }>(
        win,
        wc,
        `({ title: document.title, url: location.href, bodySample: (document.body?.innerText || '').slice(0, 6000) })`,
      );

      if (detectChallengeText(pageCheck?.title ?? '', pageCheck?.url ?? req.url, pageCheck?.bodySample ?? '')) {
        safeFocusWindow(win);
        return {
          outcome: 'paused_challenge',
          faultCode: 'challenge',
          faultScope: 'queue',
          message: '检测到平台安全验证，已暂停整批队列，请在浏览窗完成验证后继续',
        };
      }

      const raw = await safeExecuteJs<{
        outcome?: ElectronDeliveryResult['outcome'];
        deliveryAction?: ElectronDeliveryResult['deliveryAction'];
        faultCode?: string;
        message?: string;
      } | null>(win, wc, buildDeliveryScript(req));

      const outcome = raw?.outcome ?? 'failed';
      const faultCode = raw?.faultCode;
      const faultScope = classifyDeliveryFault(outcome, faultCode);
      if (
        outcome === 'awaiting_confirm' ||
        outcome === 'paused_challenge' ||
        faultCode === 'login_required'
      ) {
        safeFocusWindow(win);
      }

      return {
        outcome,
        ...(raw?.deliveryAction ? { deliveryAction: raw.deliveryAction } : {}),
        faultCode,
        faultScope,
        message: raw?.message ?? '执行完成',
      };
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        isDestroyedWindowError(err) ||
        !isWindowAlive(win)
      ) {
        return {
          outcome: 'skipped',
          faultCode: 'aborted',
          faultScope: 'queue',
          message: '采集浏览窗已关闭或已手动停止队列执行',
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
    try {
      this.tabbedBrowser?.dispose();
      this.tabbedBrowser = null;
    } catch {}
    const current = this.win;
    this.win = null;
    try {
      if (current && !current.isDestroyed()) {
        current.destroy();
      }
    } catch {
      // Ignore already-destroyed window during app shutdown
    }
  }
}
