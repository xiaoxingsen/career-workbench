import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createdWindows: FakeBrowserWindow[] = [];

class FakeWebContents extends EventEmitter {
  private destroyed = false;
  private currentUrl = '';
  private userAgent =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 CareerWorkbench/0.13.2 Chrome/134.0.0.0 Electron/43.3.0 Safari/537.36';

  debugger = {
    attach: vi.fn(() => {
      throw new Error('CDP attach should not be invoked');
    }),
    isAttached: vi.fn(() => false),
    sendCommand: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    detach: vi.fn(),
  };

  loadURLImpl: (url: string) => Promise<void> = async () => {};
  executeJavaScriptImpl: (script: string, userGesture?: boolean) => Promise<unknown> = async () => ({
    jobs: [],
  });

  private assertAlive(): void {
    if (this.destroyed) {
      throw new TypeError('Object has been destroyed');
    }
  }

  markDestroyed(): void {
    this.destroyed = true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  setURL(url: string): void {
    this.currentUrl = url;
  }

  getURL(): string {
    this.assertAlive();
    return this.currentUrl;
  }

  getUserAgent(): string {
    this.assertAlive();
    return this.userAgent;
  }

  setUserAgent(ua: string): void {
    this.assertAlive();
    this.userAgent = ua;
  }

  setWindowOpenHandler = vi.fn();

  override on(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
    this.assertAlive();
    return super.on(eventName, listener);
  }

  override once(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
    this.assertAlive();
    return super.once(eventName, listener);
  }

  override removeListener(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
    this.assertAlive();
    return super.removeListener(eventName, listener);
  }

  loadURL = vi.fn(async (url: string): Promise<void> => {
    this.assertAlive();
    return this.loadURLImpl(url);
  });

  executeJavaScript = vi.fn(async (script: string, userGesture?: boolean): Promise<unknown> => {
    this.assertAlive();
    return this.executeJavaScriptImpl(script, userGesture);
  });
}

class FakeBrowserWindow extends EventEmitter {
  private destroyed = false;
  webContents = new FakeWebContents();
  options: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    super();
    this.options = options;
    createdWindows.push(this);
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw new TypeError('Object has been destroyed');
    }
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isMinimized(): boolean {
    this.assertAlive();
    return false;
  }

  restore(): void {
    this.assertAlive();
  }

  show(): void {
    this.assertAlive();
  }

  focus(): void {
    this.assertAlive();
  }

  setTitle(): void {
    this.assertAlive();
  }

  removeMenu(): void {
    this.assertAlive();
  }

  destroy(): void {
    this.simulateUserClose();
  }

  /**
   * Simulates Electron closing & destroying both BrowserWindow and its webContents
   * before emitting the `'closed'` event.
   */
  simulateUserClose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.webContents.markDestroyed();
    this.emit('closed');
  }
}

const mockSession = {
  cookies: {
    get: vi.fn(async () => []),
    remove: vi.fn(async () => {}),
  },
  clearStorageData: vi.fn(async () => {}),
};

vi.mock('electron', () => ({
  BrowserWindow: FakeBrowserWindow,
  session: {
    fromPartition: vi.fn(() => mockSession),
  },
}));

const { DiscoveryManager } = await import('./manager');

describe('DiscoveryManager Lifecycle & Live Capture Regression Guards', () => {
  beforeEach(() => {
    createdWindows.length = 0;
    vi.clearAllMocks();
  });

  it('aborts cleanly without throwing Object has been destroyed when user closes popup mid-load', async () => {
    const manager = new DiscoveryManager();

    const searchPromise = manager.runSearch({
      platform: 'boss',
      keyword: 'AI 产品经理',
      city: '深圳',
      enrichDetails: false,
    });

    // Wait a tick for BrowserWindow + loadURL invocation
    await new Promise((r) => setTimeout(r, 10));
    const win = createdWindows[0];
    expect(win).toBeDefined();
    expect(win.options.backgroundColor).toBe('#f8fafc');
    expect(win.webContents.loadURL).toHaveBeenCalled();

    // Closing the popup destroys win + webContents before emitting 'closed' -> must NOT crash main process
    expect(() => win.simulateUserClose()).not.toThrow();

    const result = await searchPromise;
    expect(result.status).toBe('aborted');
    expect(result.jobs).toEqual([]);
  });

  it('aborts cleanly if popup is closed while extractListWithWait is running executeJavaScript', async () => {
    const manager = new DiscoveryManager();

    const searchPromise = manager.runSearch({
      platform: 'boss',
      keyword: 'AI 产品经理',
      city: '深圳',
      enrichDetails: false,
    });

    await new Promise((r) => setTimeout(r, 10));
    const win = createdWindows[0];
    win.webContents.setURL('https://www.zhipin.com/web/geek/job?query=AI&city=101280600');
    win.webContents.emit('did-finish-load');

    // Once extractListWithWait begins, simulate user closing popup mid-extraction
    let closedDuringExtract = false;
    win.webContents.executeJavaScriptImpl = async () => {
      if (!closedDuringExtract) {
        closedDuringExtract = true;
        win.simulateUserClose();
      }
      return { jobs: [] };
    };

    const result = await searchPromise;
    expect(result.status).toBe('aborted');
  });

  it('navigates directly without CDP debugger.attach, ignores blank did-finish-load, and collects jobs', async () => {
    const manager = new DiscoveryManager();
    const searchPromise = manager.runSearch({
      platform: 'boss',
      keyword: 'AI 产品经理',
      city: '深圳',
      enrichDetails: false,
    });

    await new Promise((r) => setTimeout(r, 10));
    const win = createdWindows[0];

    // Must NOT attach CDP debugger pre-navigation (root cause of Chromium blank hang)
    expect(win.webContents.debugger.attach).not.toHaveBeenCalled();

    // Spurious did-finish-load while still on about:blank must be ignored
    win.webContents.setURL('about:blank');
    win.webContents.emit('did-finish-load');
    expect(win.webContents.executeJavaScript).not.toHaveBeenCalled();

    // Once real target page loads, list extraction runs and returns collected cards
    win.webContents.setURL(
      'https://www.zhipin.com/web/geek/job?query=AI+%E4%BA%A7%E5%93%81%E7%BB%8F%E7%90%86&city=101280600',
    );
    win.webContents.executeJavaScriptImpl = async () => ({
      url: 'https://www.zhipin.com/web/geek/job?query=AI',
      title: 'BOSS直聘 - AI 产品经理',
      bodySample: 'AI 产品经理',
      hasLoginPrompt: false,
      jobs: [
        {
          platform: 'boss',
          externalId: 'job123',
          company: '示例公司',
          title: 'AI 产品经理',
          salary: '25-35K',
          city: '深圳',
          url: 'https://www.zhipin.com/job_detail/job123.html',
        },
      ],
    });
    win.webContents.emit('did-finish-load');

    const result = await searchPromise;
    expect(result.status).toBe('ok');
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      externalId: 'job123',
      company: '示例公司',
      title: 'AI 产品经理',
    });
  });

  it('loads adapter.loginUrl in openLoginWindow and renders diagnostic card on did-fail-load', async () => {
    const manager = new DiscoveryManager();
    const loginPromise = manager.openLoginWindow({ platform: 'boss' });

    await new Promise((r) => setTimeout(r, 10));
    const win = createdWindows[0];
    expect(win.webContents.loadURL).toHaveBeenCalledWith(
      'https://www.zhipin.com/web/user/?ka=header-login',
    );

    win.webContents.loadURLImpl = async (target: string) => {
      win.webContents.setURL(target);
    };
    win.webContents.emit(
      'did-fail-load',
      {},
      -105,
      'ERR_NAME_NOT_RESOLVED',
      'https://www.zhipin.com/web/user/?ka=header-login',
      true,
    );

    const status = await loginPromise;
    expect(status.loadError).toContain('-105');
    expect(win.webContents.loadURL).toHaveBeenCalledWith('about:blank');
    expect(win.webContents.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining('招聘页面加载失败'),
      true,
    );
  });

  it('suppresses target=_blank navigation during card enrichment and fills missing salary/experience/education/jd', async () => {
    const manager = new DiscoveryManager();
    const searchPromise = manager.runSearch({
      platform: 'boss',
      keyword: 'AI 产品经理',
      city: '深圳',
      maxCount: 2,
      enrichDetails: true,
    });

    await new Promise((r) => setTimeout(r, 10));
    const win = createdWindows[0];
    const windowOpenHandler = win.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as
      | ((details: { url: string }) => { action: string })
      | undefined;
    expect(windowOpenHandler).toBeDefined();

    const searchUrl = 'https://www.zhipin.com/web/geek/job?query=AI&city=101280600';
    win.webContents.setURL(searchUrl);

    let listReturned = false;
    let activeCardIndex = 0;
    win.webContents.executeJavaScriptImpl = async (script: string) => {
      if (script.includes('window.scrollBy')) return undefined;
      if (script.includes('hasLoginPrompt')) {
        if (!listReturned) {
          listReturned = true;
          return {
            url: searchUrl,
            title: 'BOSS直聘 - AI 产品经理',
            bodySample: 'AI 产品经理',
            hasLoginPrompt: false,
            jobs: [
              {
                platform: 'boss',
                externalId: 'j1',
                company: '示例甲',
                title: 'AI 产品经理',
                salary: '',
                city: '深圳',
                url: 'https://www.zhipin.com/job_detail/j1.html',
              },
              {
                platform: 'boss',
                externalId: 'j2',
                company: '示例乙',
                title: 'Agent 产品经理',
                salary: '',
                city: '深圳',
                url: 'https://www.zhipin.com/job_detail/j2.html',
              },
            ],
          };
        }
        return { url: searchUrl, title: 'BOSS直聘', bodySample: '', jobs: [] };
      }
      if (script.includes('blockAnchorNav')) {
        activeCardIndex = script.includes('"j2"') ? 2 : 1;
        // Simulate accidental <a target="_blank"> click: must be suppressed and NOT navigate loadURL
        windowOpenHandler?.({ url: `https://www.zhipin.com/job_detail/j${activeCardIndex}.html` });
        return { clicked: true };
      }
      if (script.includes('previousJd')) {
        return activeCardIndex === 1
          ? {
              matched: true,
              jd: '岗位职责：\n1. 负责企业级 Agent 与 RAG 检索系统规划上线。',
              salary: '25-35K',
              city: '深圳·南山区',
              experience: '3-5年',
              education: '本科',
            }
          : {
              matched: true,
              jd: '岗位职责：\n1. 主导多智能体编排引擎及评测指标体系建设。',
              salary: '30-45K·15薪',
              city: '深圳·福田区',
              experience: '5-10年',
              education: '硕士',
            };
      }
      return null;
    };

    win.webContents.emit('did-finish-load');

    const result = await searchPromise;
    expect(result.status).toBe('ok');
    expect(result.enrichedCount).toBe(2);
    // Search page loadURL was only called ONCE (not navigated away to job_detail)
    expect(win.webContents.loadURL).toHaveBeenCalledTimes(1);
    expect(result.jobs[0]).toMatchObject({
      externalId: 'j1',
      salary: '25-35K',
      experience: '3-5年',
      education: '本科',
    });
    expect(result.jobs[1]).toMatchObject({
      externalId: 'j2',
      salary: '30-45K·15薪',
      experience: '5-10年',
      education: '硕士',
    });
  }, 15000);

  it('collects past the initial 15-job page via scroll and next-page pagination up to maxCount', async () => {
    const manager = new DiscoveryManager();
    const searchPromise = manager.runSearch({
      platform: 'boss',
      keyword: 'AI 产品经理',
      city: '上海',
      maxCount: 25,
      enrichDetails: false,
      filters: { experience: 'y3_5', degree: 'bachelor' },
    });

    await new Promise((r) => setTimeout(r, 10));
    const win = createdWindows[0];
    const searchUrl = String(win.webContents.loadURL.mock.calls[0]?.[0] ?? '');
    expect(searchUrl).toContain('experience=105');
    expect(searchUrl).toContain('degree=203');
    win.webContents.setURL(searchUrl);

    const makeBatch = (start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const n = start + idx;
        return {
          platform: 'boss',
          externalId: `job-${n}`,
          company: `示例科技${n}`,
          title: `AI 产品经理 ${n}`,
          salary: '25-35K',
          city: '上海',
          url: `https://www.zhipin.com/job_detail/job-${n}.html`,
        };
      });

    let page = 1;
    let scrolledOnce = false;
    win.webContents.executeJavaScriptImpl = async (script: string) => {
      if (script.includes('hasLoginPrompt')) {
        if (page === 1) {
          return {
            url: searchUrl,
            title: 'BOSS直聘 - AI 产品经理',
            bodySample: 'AI 产品经理',
            hasLoginPrompt: false,
            jobs: scrolledOnce ? makeBatch(1, 20) : makeBatch(1, 15),
          };
        }
        return {
          url: searchUrl,
          title: 'BOSS直聘 - AI 产品经理 - 第2页',
          bodySample: 'AI 产品经理',
          hasLoginPrompt: false,
          jobs: makeBatch(21, 10),
        };
      }
      if (script.includes('window.scrollBy')) {
        if (!scrolledOnce) {
          scrolledOnce = true;
          return { scrolled: true };
        }
        return { scrolled: false };
      }
      if (script.includes('available:')) {
        return { available: page === 1 };
      }
      if (script.includes('clickedNext: true')) {
        page = 2;
        return { clickedNext: true };
      }
      return null;
    };

    win.webContents.emit('did-finish-load');
    const result = await searchPromise;
    expect(result.status).toBe('ok');
    expect(result.jobs).toHaveLength(25);
    expect(result.jobs[0]?.externalId).toBe('job-1');
    expect(result.jobs[24]?.externalId).toBe('job-25');
  }, 15000);
});
