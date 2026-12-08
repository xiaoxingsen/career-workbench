import {
  clipboard,
  ipcMain,
  Menu,
  shell,
  WebContentsView,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import {
  CHROME_HEIGHT,
  normalizeBrowserInputUrl,
  type DiscoveryBrowserState,
  type DiscoveryTabInfo,
} from './browser-chrome';
import { websiteUserAgent } from './utils';

const BROWSER_CHANNELS = [
  'jade:discovery-browser:get-state',
  'jade:discovery-browser:create-tab',
  'jade:discovery-browser:activate-tab',
  'jade:discovery-browser:close-tab',
  'jade:discovery-browser:navigate',
  'jade:discovery-browser:back',
  'jade:discovery-browser:forward',
  'jade:discovery-browser:reload',
  'jade:discovery-browser:stop',
  'jade:discovery-browser:copy-url',
  'jade:discovery-browser:open-external',
] as const;

interface TabRecord {
  id: string;
  view: WebContentsView;
  title: string;
  url: string;
  isLoading: boolean;
}

export interface TabbedBrowserOptions {
  win: BrowserWindow;
  partition: string;
  isSuppressPopupNavigation: () => boolean;
  isLoadingUrl: () => boolean;
  onIdleLoadError: (wc: WebContents, code: number, desc: string, failedUrl: string) => void;
  onIdleRenderGone: (wc: WebContents, reason: string) => void;
}

function isAliveWin(win: BrowserWindow | null | undefined): win is BrowserWindow {
  if (!win) return false;
  try {
    return !win.isDestroyed() && Boolean(win.webContents) && !win.webContents.isDestroyed();
  } catch {
    return false;
  }
}

function isAliveWc(wc: WebContents | null | undefined): wc is WebContents {
  if (!wc) return false;
  try {
    return !wc.isDestroyed();
  } catch {
    return false;
  }
}

function navFlags(wc: WebContents): {
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;
} {
  if (!isAliveWc(wc)) {
    return { canGoBack: false, canGoForward: false, goBack: () => {}, goForward: () => {} };
  }
  const anyWc = wc as unknown as {
    navigationHistory?: {
      canGoBack?: () => boolean;
      canGoForward?: () => boolean;
      goBack?: () => void;
      goForward?: () => void;
    };
    canGoBack?: () => boolean;
    canGoForward?: () => boolean;
    goBack?: () => void;
    goForward?: () => void;
  };
  const nh = anyWc.navigationHistory;
  return {
    canGoBack: Boolean(nh?.canGoBack?.() ?? anyWc.canGoBack?.() ?? false),
    canGoForward: Boolean(nh?.canGoForward?.() ?? anyWc.canGoForward?.() ?? false),
    goBack: () => {
      if (nh?.goBack) nh.goBack();
      else anyWc.goBack?.();
    },
    goForward: () => {
      if (nh?.goForward) nh.goForward();
      else anyWc.goForward?.();
    },
  };
}

/**
 * Hosts a Chrome-like tab strip + address bar inside the discovery BrowserWindow
 * and manages isolated WebContentsView tabs under a shared login partition.
 */
export class TabbedBrowser {
  private readonly win: BrowserWindow;
  private readonly partition: string;
  private readonly opts: TabbedBrowserOptions;
  private readonly tabs: TabRecord[] = [];
  private activeTabId: string | null = null;
  private nextTabSeq = 1;
  private disposed = false;

  private readonly onResize = () => this.syncBounds();
  private readonly onHostInput = (event: Electron.Event, input: Electron.Input) => {
    this.handleShortcutInput(event, input);
  };

  constructor(opts: TabbedBrowserOptions) {
    this.opts = opts;
    this.win = opts.win;
    this.partition = opts.partition;

    this.win.on('resize', this.onResize);
    this.win.on('maximize', this.onResize);
    this.win.on('unmaximize', this.onResize);

    if (isAliveWc(this.win.webContents)) {
      this.win.webContents.on('before-input-event', this.onHostInput);
    }
    this.registerIpc();
  }

  getState(): DiscoveryBrowserState {
    return {
      tabs: this.tabs.map((t): DiscoveryTabInfo => {
        const nav = navFlags(t.view.webContents);
        return {
          id: t.id,
          title: t.title || '新标签页',
          url: t.url,
          isLoading: t.isLoading,
          canGoBack: nav.canGoBack,
          canGoForward: nav.canGoForward,
        };
      }),
      activeTabId: this.activeTabId,
    };
  }

  private pushState(): void {
    if (this.disposed || !isAliveWin(this.win)) return;
    try {
      const state = this.getState();
      this.win.webContents.send('jade:discovery-browser:state', state);
      const active = this.tabs.find((t) => t.id === this.activeTabId);
      if (active && active.title) {
        this.win.setTitle(`岗位采集浏览器 · ${active.title}`);
      }
    } catch {
      // Ignore transient sends during window teardown
    }
  }

  syncBounds(): void {
    if (this.disposed || !isAliveWin(this.win)) return;
    const active = this.tabs.find((t) => t.id === this.activeTabId);
    if (!active) return;
    try {
      const [width, height] = this.win.getContentSize();
      active.view.setBounds({
        x: 0,
        y: CHROME_HEIGHT,
        width: Math.max(240, width),
        height: Math.max(80, height - CHROME_HEIGHT),
      });
    } catch {
      // Ignore if window resized mid-dispose
    }
  }

  private handleShortcutInput(event: Electron.Event, input: Electron.Input): void {
    if (this.disposed || input.type !== 'keyDown') return;
    const mod = Boolean(input.control || input.meta);
    const key = (input.key || '').toLowerCase();

    if (mod && key === 't') {
      event.preventDefault();
      this.createTab('about:blank', { activate: true });
      this.focusAddressBar();
      return;
    }
    if (mod && key === 'w') {
      event.preventDefault();
      if (this.activeTabId) this.closeTab(this.activeTabId);
      return;
    }
    if (mod && key === 'l') {
      event.preventDefault();
      this.focusAddressBar();
      return;
    }
    if (mod && key === 'tab' && this.tabs.length > 1) {
      event.preventDefault();
      const idx = this.tabs.findIndex((t) => t.id === this.activeTabId);
      const step = input.shift ? -1 : 1;
      const next = this.tabs[(idx + step + this.tabs.length) % this.tabs.length];
      if (next) this.activateTab(next.id);
      return;
    }
    if (key === 'f5' || (mod && key === 'r')) {
      event.preventDefault();
      const activeWc = this.getActiveWebContents();
      if (activeWc) activeWc.reload();
      return;
    }
    if (input.alt && input.key === 'ArrowLeft') {
      event.preventDefault();
      const activeWc = this.getActiveWebContents();
      if (activeWc) navFlags(activeWc).goBack();
      return;
    }
    if (input.alt && input.key === 'ArrowRight') {
      event.preventDefault();
      const activeWc = this.getActiveWebContents();
      if (activeWc) navFlags(activeWc).goForward();
    }
  }

  focusAddressBar(): void {
    if (this.disposed || !isAliveWin(this.win)) return;
    try {
      this.win.webContents.focus();
      this.win.webContents.send('jade:discovery-browser:focus-address');
    } catch {
      // Ignore focus failures
    }
  }

  createTab(initialUrl = 'about:blank', options: { activate?: boolean } = {}): WebContents {
    const activate = options.activate !== false;
    const view = new WebContentsView({
      webPreferences: {
        partition: this.partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
      },
    });

    const wc = view.webContents;
    wc.setUserAgent(websiteUserAgent(wc.getUserAgent()));

    const tab: TabRecord = {
      id: `tab-${this.nextTabSeq++}`,
      view,
      title: initialUrl === 'about:blank' ? '新标签页' : '加载中…',
      url: initialUrl,
      isLoading: false,
    };
    this.tabs.push(tab);

    wc.setWindowOpenHandler(({ url }) => {
      if (this.opts.isSuppressPopupNavigation()) {
        return { action: 'deny' };
      }
      if (/^https?:\/\//i.test(url) && !this.disposed) {
        this.createTab(url, { activate: true });
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url) && url !== 'about:blank') {
        event.preventDefault();
        return;
      }
      if (this.opts.isSuppressPopupNavigation()) {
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

    wc.on('page-title-updated', (_e, nextTitle) => {
      if (nextTitle?.trim()) {
        tab.title = nextTitle.trim();
        this.pushState();
      }
    });

    const syncNavState = () => {
      if (!isAliveWc(wc)) return;
      try {
        tab.url = wc.getURL() || tab.url;
        if (!tab.title || tab.title === '加载中…') {
          tab.title = wc.getTitle() || (tab.url === 'about:blank' ? '新标签页' : tab.url);
        }
      } catch {
        // Ignore if destroyed
      }
      this.pushState();
    };

    wc.on('did-navigate', syncNavState);
    wc.on('did-navigate-in-page', syncNavState);
    wc.on('did-finish-load', syncNavState);
    wc.on('did-start-loading', () => {
      tab.isLoading = true;
      this.pushState();
    });
    wc.on('did-stop-loading', () => {
      tab.isLoading = false;
      syncNavState();
    });

    wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || this.opts.isLoadingUrl()) return;
      if (!failedUrl || failedUrl === 'about:blank') return;
      this.opts.onIdleLoadError(wc, code, desc, failedUrl);
    });

    wc.on('render-process-gone', (_e, details) => {
      if (this.opts.isLoadingUrl()) return;
      this.opts.onIdleRenderGone(wc, details?.reason || 'unknown');
    });

    wc.on('before-input-event', (event, input) => {
      this.handleShortcutInput(event, input);
    });

    wc.on('context-menu', (_e, params) => {
      this.showContextMenu(wc, params);
    });

    if (activate || !this.activeTabId) {
      this.activateTab(tab.id);
    } else {
      this.pushState();
    }

    const normalized = normalizeBrowserInputUrl(initialUrl);
    if (normalized !== 'about:blank') {
      void wc.loadURL(normalized).catch(() => {});
    } else {
      void wc.loadURL('about:blank').catch(() => {});
    }

    return wc;
  }

  private showContextMenu(wc: WebContents, params: Electron.ContextMenuParams): void {
    if (this.disposed || !isAliveWin(this.win) || !isAliveWc(wc)) return;
    const nav = navFlags(wc);
    const items: MenuItemConstructorOptions[] = [];

    if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
      items.push(
        {
          label: '在新标签页打开链接',
          click: () => this.createTab(params.linkURL, { activate: true }),
        },
        {
          label: '复制链接地址',
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: 'separator' },
      );
    }

    if (params.selectionText) {
      items.push({ label: '复制选中文本', role: 'copy' });
    }
    if (params.isEditable) {
      items.push(
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
        { type: 'separator' },
      );
    }

    items.push(
      { label: '返回', enabled: nav.canGoBack, click: () => nav.goBack() },
      { label: '前进', enabled: nav.canGoForward, click: () => nav.goForward() },
      { label: '刷新页面', click: () => wc.reload() },
      { type: 'separator' },
      {
        label: '复制当前页网址',
        click: () => {
          const url = isAliveWc(wc) ? wc.getURL() : '';
          if (url && url !== 'about:blank') clipboard.writeText(url);
        },
      },
      {
        label: '新建空白标签页',
        click: () => {
          this.createTab('about:blank', { activate: true });
          this.focusAddressBar();
        },
      },
    );

    Menu.buildFromTemplate(items).popup({ window: this.win });
  }

  activateTab(tabId: string): boolean {
    if (this.disposed || !isAliveWin(this.win)) return false;
    const next = this.tabs.find((t) => t.id === tabId);
    if (!next) return false;

    const prev = this.tabs.find((t) => t.id === this.activeTabId);
    if (prev && prev.id !== next.id) {
      try {
        this.win.contentView.removeChildView(prev.view);
      } catch {
        // Ignore if not currently attached
      }
    }

    this.activeTabId = next.id;
    try {
      this.win.contentView.addChildView(next.view);
    } catch {
      // Ignore if already attached
    }
    this.syncBounds();
    this.pushState();
    return true;
  }

  closeTab(tabId: string): void {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const [removed] = this.tabs.splice(idx, 1);

    if (isAliveWin(this.win)) {
      try {
        this.win.contentView.removeChildView(removed.view);
      } catch {
        // Ignore
      }
    }
    try {
      const wc = removed.view.webContents as WebContents & { close?: () => void };
      if (isAliveWc(wc) && typeof wc.close === 'function') {
        wc.close();
      }
    } catch {
      // Ignore close error
    }

    if (this.tabs.length === 0) {
      this.activeTabId = null;
      if (isAliveWin(this.win)) {
        this.win.close();
      }
      return;
    }

    if (this.activeTabId === tabId) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      this.activeTabId = null;
      this.activateTab(next.id);
    } else {
      this.pushState();
    }
  }

  /**
   * Switches to an existing tab on `domains` if already open, reuses a blank tab,
   * or opens a new tab so users can keep BOSS and Liepin side by side.
   */
  openOrFocusPlatformTab(
    targetUrl: string,
    domains: readonly string[],
  ): { wc: WebContents; alreadyOnTarget: boolean } {
    const matchTab = this.tabs.find((t) => {
      const u = (t.url || '').toLowerCase();
      return domains.some((d) => u.includes(d.toLowerCase()));
    });
    if (matchTab) {
      this.activateTab(matchTab.id);
      return { wc: matchTab.view.webContents, alreadyOnTarget: true };
    }

    const active = this.tabs.find((t) => t.id === this.activeTabId);
    if (active && (!active.url || active.url === 'about:blank')) {
      return { wc: active.view.webContents, alreadyOnTarget: false };
    }

    const wc = this.createTab('about:blank', { activate: true });
    return { wc, alreadyOnTarget: false };
  }

  getActiveWebContents(): WebContents | null {
    if (this.disposed) return null;
    const active = this.tabs.find((t) => t.id === this.activeTabId);
    if (active && isAliveWc(active.view.webContents)) {
      return active.view.webContents;
    }
    if (this.tabs.length > 0) {
      const first = this.tabs[0];
      if (isAliveWc(first.view.webContents)) {
        this.activateTab(first.id);
        return first.view.webContents;
      }
    }
    return this.createTab('about:blank', { activate: true });
  }

  copyActiveUrl(): { ok: boolean; url: string } {
    const wc = this.getActiveWebContents();
    if (!wc || !isAliveWc(wc)) return { ok: false, url: '' };
    const url = wc.getURL() || '';
    if (!url || url === 'about:blank') return { ok: false, url: '' };
    clipboard.writeText(url);
    return { ok: true, url };
  }

  private assertAuthorizedSender(event: Electron.IpcMainInvokeEvent): boolean {
    return !this.disposed && isAliveWin(this.win) && event.sender === this.win.webContents;
  }

  private registerIpc(): void {
    for (const ch of BROWSER_CHANNELS) {
      ipcMain.removeHandler(ch);
    }

    ipcMain.handle('jade:discovery-browser:get-state', (event) => {
      if (!this.assertAuthorizedSender(event)) return { tabs: [], activeTabId: null };
      return this.getState();
    });

    ipcMain.handle('jade:discovery-browser:create-tab', (event, rawUrl?: unknown) => {
      if (!this.assertAuthorizedSender(event)) return { tabs: [], activeTabId: null };
      const url = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : 'about:blank';
      this.createTab(url, { activate: true });
      return this.getState();
    });

    ipcMain.handle('jade:discovery-browser:activate-tab', (event, tabId?: unknown) => {
      if (!this.assertAuthorizedSender(event)) return { tabs: [], activeTabId: null };
      if (typeof tabId === 'string') this.activateTab(tabId);
      return this.getState();
    });

    ipcMain.handle('jade:discovery-browser:close-tab', (event, tabId?: unknown) => {
      if (!this.assertAuthorizedSender(event)) return { tabs: [], activeTabId: null };
      if (typeof tabId === 'string') this.closeTab(tabId);
      return this.getState();
    });

    ipcMain.handle('jade:discovery-browser:navigate', (event, rawUrl?: unknown) => {
      if (!this.assertAuthorizedSender(event)) return { tabs: [], activeTabId: null };
      if (typeof rawUrl === 'string' && rawUrl.trim()) {
        const wc = this.getActiveWebContents();
        if (wc && isAliveWc(wc)) {
          const target = normalizeBrowserInputUrl(rawUrl);
          void wc.loadURL(target).catch(() => {});
        }
      }
      return this.getState();
    });

    ipcMain.handle('jade:discovery-browser:back', (event) => {
      if (!this.assertAuthorizedSender(event)) return;
      const wc = this.getActiveWebContents();
      if (wc) navFlags(wc).goBack();
    });

    ipcMain.handle('jade:discovery-browser:forward', (event) => {
      if (!this.assertAuthorizedSender(event)) return;
      const wc = this.getActiveWebContents();
      if (wc) navFlags(wc).goForward();
    });

    ipcMain.handle('jade:discovery-browser:reload', (event) => {
      if (!this.assertAuthorizedSender(event)) return;
      const wc = this.getActiveWebContents();
      if (wc && isAliveWc(wc)) wc.reload();
    });

    ipcMain.handle('jade:discovery-browser:stop', (event) => {
      if (!this.assertAuthorizedSender(event)) return;
      const wc = this.getActiveWebContents();
      if (wc && isAliveWc(wc)) wc.stop();
    });

    ipcMain.handle('jade:discovery-browser:copy-url', (event) => {
      if (!this.assertAuthorizedSender(event)) return { ok: false, url: '' };
      return this.copyActiveUrl();
    });

    ipcMain.handle('jade:discovery-browser:open-external', (event) => {
      if (!this.assertAuthorizedSender(event)) return { ok: false };
      const wc = this.getActiveWebContents();
      const url = wc && isAliveWc(wc) ? wc.getURL() : '';
      if (url && /^https?:\/\//i.test(url)) {
        void shell.openExternal(url);
        return { ok: true };
      }
      return { ok: false };
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const ch of BROWSER_CHANNELS) {
      try {
        ipcMain.removeHandler(ch);
      } catch {
        // Ignore cleanup errors
      }
    }

    if (isAliveWin(this.win)) {
      this.win.removeListener('resize', this.onResize);
      this.win.removeListener('maximize', this.onResize);
      this.win.removeListener('unmaximize', this.onResize);
      try {
        if (isAliveWc(this.win.webContents)) {
          this.win.webContents.removeListener('before-input-event', this.onHostInput);
        }
      } catch {}
    }

    for (const tab of this.tabs.splice(0, this.tabs.length)) {
      if (isAliveWin(this.win)) {
        try {
          this.win.contentView.removeChildView(tab.view);
        } catch {}
      }
      try {
        const wc = tab.view.webContents as WebContents & { close?: () => void };
        if (isAliveWc(wc) && typeof wc.close === 'function') {
          wc.close();
        }
      } catch {}
    }
    this.activeTabId = null;
  }
}
