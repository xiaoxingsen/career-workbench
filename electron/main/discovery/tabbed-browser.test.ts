import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createdViews: FakeWebContentsView[] = [];
const registeredIpc = new Map<string, (...args: unknown[]) => unknown>();
const mockClipboard = { writeText: vi.fn() };
const mockShell = { openExternal: vi.fn(async () => {}) };
const mockMenu = {
  buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })),
};

class FakeTabWebContents extends EventEmitter {
  private destroyed = false;
  private currentUrl = 'about:blank';
  private title = '';
  private ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 CareerWorkbench/0.16.2 Chrome/134.0.0.0 Electron/43.3.0 Safari/537.36';
  windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null;

  navigationHistory = {
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    goBack: vi.fn(),
    goForward: vi.fn(),
  };

  isDestroyed(): boolean {
    return this.destroyed;
  }

  close(): void {
    this.destroyed = true;
  }

  getURL(): string {
    return this.currentUrl;
  }

  getTitle(): string {
    return this.title;
  }

  getUserAgent(): string {
    return this.ua;
  }

  setUserAgent(next: string): void {
    this.ua = next;
  }

  setWindowOpenHandler(handler: (details: { url: string }) => { action: string }): void {
    this.windowOpenHandler = handler;
  }

  loadURL = vi.fn(async (url: string) => {
    this.currentUrl = url;
  });

  reload = vi.fn();
  stop = vi.fn();
  send = vi.fn();
  focus = vi.fn();
}

class FakeWebContentsView {
  webContents = new FakeTabWebContents();
  bounds: { x: number; y: number; width: number; height: number } | null = null;
  options: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
    createdViews.push(this);
  }

  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds = bounds;
  }
}

class FakeHostWindow extends EventEmitter {
  private destroyed = false;
  webContents = new FakeTabWebContents();
  contentView = {
    children: [] as FakeWebContentsView[],
    addChildView: vi.fn((view: FakeWebContentsView) => {
      if (!this.contentView.children.includes(view)) {
        this.contentView.children.push(view);
      }
    }),
    removeChildView: vi.fn((view: FakeWebContentsView) => {
      this.contentView.children = this.contentView.children.filter((v) => v !== view);
    }),
  };

  isDestroyed(): boolean {
    return this.destroyed;
  }

  getContentSize(): [number, number] {
    return [1200, 820];
  }

  setTitle = vi.fn();
  close = vi.fn(() => {
    this.destroyed = true;
    this.emit('closed');
  });
}

vi.mock('electron', () => ({
  WebContentsView: FakeWebContentsView,
  clipboard: mockClipboard,
  shell: mockShell,
  Menu: mockMenu,
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredIpc.set(channel, handler);
    }),
    removeHandler: vi.fn((channel: string) => {
      registeredIpc.delete(channel);
    }),
  },
}));

const { CHROME_HEIGHT, buildDiscoveryChromeHtml, normalizeBrowserInputUrl } = await import(
  './browser-chrome'
);
const { TabbedBrowser } = await import('./tabbed-browser');

describe('Discovery Multi-Tab Browser Chrome & Controller', () => {
  beforeEach(() => {
    createdViews.length = 0;
    registeredIpc.clear();
    vi.clearAllMocks();
  });

  it('normalizes URLs, domains, localhost, search queries, and blocks unsafe schemes', () => {
    expect(normalizeBrowserInputUrl('')).toBe('about:blank');
    expect(normalizeBrowserInputUrl('javascript:alert(1)')).toBe('about:blank');
    expect(normalizeBrowserInputUrl('file:///C:/Windows/win.ini')).toBe('about:blank');
    expect(normalizeBrowserInputUrl('www.zhipin.com/web/geek/job')).toBe(
      'https://www.zhipin.com/web/geek/job',
    );
    expect(normalizeBrowserInputUrl('localhost:3000/career')).toBe('http://localhost:3000/career');
    expect(normalizeBrowserInputUrl('https://www.liepin.com/zhaopin/')).toBe(
      'https://www.liepin.com/zhaopin/',
    );
    expect(normalizeBrowserInputUrl('AI 产品经理 上海')).toBe(
      'https://cn.bing.com/search?q=AI%20%E4%BA%A7%E5%93%81%E7%BB%8F%E7%90%86%20%E4%B8%8A%E6%B5%B7',
    );

    const html = buildDiscoveryChromeHtml();
    expect(html).toContain('id="tab-bar"');
    expect(html).toContain('id="url-input"');
    expect(html).toContain('复制网址');
    expect(html).toContain('BOSS直聘');
    expect(html).toContain('猎聘');
  });

  it('creates, switches, positions below chrome height, and closes tabs cleanly', async () => {
    const win = new FakeHostWindow();
    let suppressPopup = false;
    const browser = new TabbedBrowser({
      win: win as unknown as Electron.BrowserWindow,
      partition: 'persist:career-discovery',
      isSuppressPopupNavigation: () => suppressPopup,
      isLoadingUrl: () => false,
      onIdleLoadError: vi.fn(),
      onIdleRenderGone: vi.fn(),
    });

    browser.createTab('https://www.zhipin.com', { activate: true });
    expect(createdViews).toHaveLength(1);
    expect(createdViews[0].bounds).toEqual({
      x: 0,
      y: CHROME_HEIGHT,
      width: 1200,
      height: 820 - CHROME_HEIGHT,
    });
    expect(createdViews[0].webContents.getUserAgent()).not.toContain('Electron');

    browser.createTab('https://www.liepin.com', { activate: true });
    expect(createdViews).toHaveLength(2);
    const state2 = browser.getState();
    expect(state2.tabs).toHaveLength(2);
    expect(state2.activeTabId).toBe('tab-2');
    expect(win.contentView.children).toEqual([createdViews[1]]);

    // target=_blank opens a new tab when popup suppression is off, and is blocked when on
    createdViews[1].webContents.windowOpenHandler?.({
      url: 'https://www.liepin.com/job/123.shtml',
    });
    expect(createdViews).toHaveLength(3);
    expect(browser.getState().activeTabId).toBe('tab-3');

    suppressPopup = true;
    createdViews[2].webContents.windowOpenHandler?.({
      url: 'https://www.liepin.com/job/456.shtml',
    });
    expect(createdViews).toHaveLength(3);
    suppressPopup = false;

    // Copy active URL writes current tab URL to clipboard
    const copied = browser.copyActiveUrl();
    expect(copied.ok).toBe(true);
    expect(mockClipboard.writeText).toHaveBeenCalledWith('https://www.liepin.com/job/123.shtml');

    // Close active tab falls back to adjacent tab; closing last closes host window
    browser.closeTab('tab-3');
    expect(browser.getState().activeTabId).toBe('tab-2');
    browser.closeTab('tab-2');
    browser.closeTab('tab-1');
    expect(win.close).toHaveBeenCalledTimes(1);

    browser.dispose();
    expect(registeredIpc.size).toBe(0);
  });

  it('switches to matching existing domain tab without clobbering other platform tabs', () => {
    const win = new FakeHostWindow();
    const browser = new TabbedBrowser({
      win: win as unknown as Electron.BrowserWindow,
      partition: 'persist:career-discovery',
      isSuppressPopupNavigation: () => false,
      isLoadingUrl: () => false,
      onIdleLoadError: vi.fn(),
      onIdleRenderGone: vi.fn(),
    });

    browser.createTab('https://www.zhipin.com/web/geek/job', { activate: true });
    const lp = browser.openOrFocusPlatformTab('https://www.liepin.com/zhaopin/', ['liepin.com']);
    expect(lp.alreadyOnTarget).toBe(false);
    expect(browser.getState().tabs).toHaveLength(2);

    const bossAgain = browser.openOrFocusPlatformTab('https://www.zhipin.com', ['zhipin.com']);
    expect(bossAgain.alreadyOnTarget).toBe(true);
    expect(browser.getState().activeTabId).toBe('tab-1');

    browser.dispose();
  });
});
