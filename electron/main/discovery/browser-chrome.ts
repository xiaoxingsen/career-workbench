export const CHROME_HEIGHT = 84;

export interface DiscoveryTabInfo {
  id: string;
  title: string;
  url: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface DiscoveryBrowserState {
  tabs: DiscoveryTabInfo[];
  activeTabId: string | null;
}

const BLOCKED_SCHEMES_RE = /^(?:javascript|file|vbscript|data):/i;
const HOST_OR_DOMAIN_RE = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#].*)?$/i;

/** Normalizes user-typed address bar text into a safe navigable URL or search query URL. */
export function normalizeBrowserInputUrl(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'about:blank') return 'about:blank';
  if (BLOCKED_SCHEMES_RE.test(trimmed)) return 'about:blank';

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).toString();
    } catch {
      return 'about:blank';
    }
  }

  if (!/\s/.test(trimmed) && HOST_OR_DOMAIN_RE.test(trimmed)) {
    const scheme = /^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(trimmed)
      ? 'http://'
      : 'https://';
    try {
      return new URL(`${scheme}${trimmed}`).toString();
    } catch {
      return 'about:blank';
    }
  }

  return `https://cn.bing.com/search?q=${encodeURIComponent(trimmed)}`;
}

/** Builds self-contained offline HTML for the Chrome-like top tab strip + address toolbar. */
export function buildDiscoveryChromeHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>岗位采集浏览器</title>
<style>
  * { box-sizing: border-box; user-select: none; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 84px; overflow: hidden;
    font-family: "Microsoft YaHei", "PingFang SC", system-ui, -apple-system, sans-serif;
    background: #e2e8f0; color: #0f172a;
  }
  .chrome-root {
    display: flex; flex-direction: column; width: 100%; height: 84px;
    border-bottom: 1px solid #cbd5e1;
  }
  .tab-bar {
    display: flex; align-items: flex-end; gap: 4px;
    height: 38px; padding: 6px 8px 0 8px;
    background: #dde4ee; overflow-x: auto; scrollbar-width: none;
  }
  .tab-bar::-webkit-scrollbar { display: none; }
  .tab {
    display: inline-flex; align-items: center; gap: 6px;
    min-width: 110px; max-width: 210px; height: 30px;
    padding: 0 8px 0 10px; border-radius: 8px 8px 0 0;
    background: rgba(255,255,255,0.45); color: #475569;
    font-size: 12px; cursor: pointer; flex-shrink: 0;
    border: 1px solid transparent; border-bottom: none;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .tab:hover { background: rgba(255,255,255,0.75); color: #0f172a; }
  .tab.active {
    background: #ffffff; color: #0f172a; font-weight: 600;
    border-color: #cbd5e1;
    box-shadow: 0 -1px 3px rgba(15,23,42,0.06);
  }
  .tab-dot {
    width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0;
    background: #94a3b8;
  }
  .tab.active .tab-dot { background: #10b981; }
  .tab.loading .tab-dot {
    background: #0ea5e9;
    animation: pulse 0.8s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.75); }
  }
  .tab-title {
    flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .tab-close {
    width: 16px; height: 16px; border: none; border-radius: 4px;
    background: transparent; color: #64748b; font-size: 13px; line-height: 16px;
    padding: 0; cursor: pointer; flex-shrink: 0; display: inline-flex;
    align-items: center; justify-content: center;
  }
  .tab-close:hover { background: #e2e8f0; color: #0f172a; }
  .new-tab-btn {
    width: 28px; height: 28px; margin-bottom: 2px; border: none; border-radius: 6px;
    background: transparent; color: #334155; font-size: 18px; line-height: 28px;
    cursor: pointer; flex-shrink: 0; display: inline-flex;
    align-items: center; justify-content: center;
  }
  .new-tab-btn:hover { background: rgba(255,255,255,0.75); color: #0f172a; }
  .nav-bar {
    display: flex; align-items: center; gap: 6px;
    height: 46px; padding: 0 10px; background: #ffffff;
  }
  .nav-btn {
    width: 28px; height: 28px; border: none; border-radius: 6px;
    background: transparent; color: #334155; font-size: 14px;
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .nav-btn:hover:not(:disabled) { background: #f1f5f9; color: #0f172a; }
  .nav-btn:disabled { opacity: 0.32; cursor: default; }
  .url-wrap {
    flex: 1; display: flex; align-items: center; min-width: 160px; height: 30px;
    background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 15px;
    padding: 0 10px; gap: 6px;
  }
  .url-wrap:focus-within {
    background: #ffffff; border-color: #38bdf8;
    box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.18);
  }
  #url-input {
    flex: 1; border: none; outline: none; background: transparent;
    font-size: 12px; color: #0f172a; user-select: text; min-width: 60px;
  }
  .pill-btn {
    height: 26px; padding: 0 9px; border-radius: 6px;
    border: 1px solid #cbd5e1; background: #f8fafc; color: #334155;
    font-size: 11px; font-weight: 500; cursor: pointer; flex-shrink: 0;
    white-space: nowrap;
  }
  .pill-btn:hover { background: #e2e8f0; color: #0f172a; }
  .pill-btn.copied {
    background: #ecfdf5; border-color: #34d399; color: #047857;
  }
  .quick-sites {
    display: flex; align-items: center; gap: 4px; flex-shrink: 0;
  }
  .site-btn {
    height: 24px; padding: 0 7px; border-radius: 5px;
    border: 1px solid #e2e8f0; background: #ffffff; color: #475569;
    font-size: 11px; cursor: pointer; white-space: nowrap;
  }
  .site-btn:hover { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
  @media (max-width: 780px) {
    .quick-sites { display: none; }
  }
</style>
</head>
<body>
<div class="chrome-root">
  <div id="tab-bar" class="tab-bar">
    <button id="new-tab-btn" class="new-tab-btn" title="新建标签页 (Ctrl+T)">+</button>
  </div>
  <div class="nav-bar">
    <button id="back-btn" class="nav-btn" title="后退 (Alt+←)">←</button>
    <button id="fwd-btn" class="nav-btn" title="前进 (Alt+→)">→</button>
    <button id="reload-btn" class="nav-btn" title="刷新 / 停止 (F5)">↻</button>
    <div class="url-wrap">
      <input id="url-input" type="text" spellcheck="false" placeholder="输入招聘网站链接或搜索词，按 Enter 前往…" />
    </div>
    <button id="copy-btn" class="pill-btn" title="复制当前页网址到剪贴板">复制网址</button>
    <div class="quick-sites" title="点击跳转当前标签页，Ctrl+点击在新标签页打开">
      <button class="site-btn" data-url="https://www.zhipin.com">BOSS直聘</button>
      <button class="site-btn" data-url="https://www.liepin.com/zhaopin/">猎聘</button>
      <button class="site-btn" data-url="https://www.zhaopin.com">智联</button>
      <button class="site-btn" data-url="https://www.lagou.com">拉勾</button>
    </div>
    <button id="ext-btn" class="pill-btn" title="在系统默认浏览器中打开当前页">外部打开</button>
  </div>
</div>
<script>
(() => {
  const api = window.discoveryBrowser;
  if (!api) return;
  const tabBar = document.getElementById('tab-bar');
  const newTabBtn = document.getElementById('new-tab-btn');
  const backBtn = document.getElementById('back-btn');
  const fwdBtn = document.getElementById('fwd-btn');
  const reloadBtn = document.getElementById('reload-btn');
  const urlInput = document.getElementById('url-input');
  const copyBtn = document.getElementById('copy-btn');
  const extBtn = document.getElementById('ext-btn');

  let currentState = { tabs: [], activeTabId: null };
  let isEditingUrl = false;
  let lastActiveUrl = '';

  function render(state) {
    currentState = state || { tabs: [], activeTabId: null };
    Array.from(tabBar.querySelectorAll('.tab')).forEach((el) => el.remove());

    for (const tab of currentState.tabs) {
      const btn = document.createElement('div');
      btn.className = 'tab' + (tab.id === currentState.activeTabId ? ' active' : '') + (tab.isLoading ? ' loading' : '');
      btn.title = (tab.title || '新标签页') + (tab.url ? '\\n' + tab.url : '');

      const dot = document.createElement('span');
      dot.className = 'tab-dot';
      btn.appendChild(dot);

      const titleSpan = document.createElement('span');
      titleSpan.className = 'tab-title';
      titleSpan.textContent = tab.title || '新标签页';
      btn.appendChild(titleSpan);

      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close';
      closeBtn.type = 'button';
      closeBtn.title = '关闭标签页';
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void api.closeTab(tab.id);
      });
      btn.appendChild(closeBtn);

      btn.addEventListener('click', () => {
        void api.activateTab(tab.id);
      });
      btn.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          void api.closeTab(tab.id);
        }
      });

      tabBar.insertBefore(btn, newTabBtn);
    }

    const activeTab = currentState.tabs.find((t) => t.id === currentState.activeTabId) || null;
    backBtn.disabled = !(activeTab && activeTab.canGoBack);
    fwdBtn.disabled = !(activeTab && activeTab.canGoForward);
    reloadBtn.textContent = activeTab && activeTab.isLoading ? '✕' : '↻';
    reloadBtn.title = activeTab && activeTab.isLoading ? '停止加载' : '刷新 (F5)';
    lastActiveUrl = activeTab ? (activeTab.url || '') : '';
    if (!isEditingUrl && document.activeElement !== urlInput) {
      urlInput.value = lastActiveUrl === 'about:blank' ? '' : lastActiveUrl;
    }
  }

  newTabBtn.addEventListener('click', () => {
    void api.createTab();
    setTimeout(() => { urlInput.focus(); urlInput.select(); }, 60);
  });
  tabBar.addEventListener('dblclick', (e) => {
    if (e.target === tabBar) {
      void api.createTab();
      setTimeout(() => { urlInput.focus(); urlInput.select(); }, 60);
    }
  });

  backBtn.addEventListener('click', () => void api.goBack());
  fwdBtn.addEventListener('click', () => void api.goForward());
  reloadBtn.addEventListener('click', () => {
    const activeTab = currentState.tabs.find((t) => t.id === currentState.activeTabId);
    if (activeTab && activeTab.isLoading) void api.stop();
    else void api.reload();
  });

  urlInput.addEventListener('focus', () => {
    isEditingUrl = true;
    setTimeout(() => urlInput.select(), 0);
  });
  urlInput.addEventListener('blur', () => {
    isEditingUrl = false;
    urlInput.value = lastActiveUrl === 'about:blank' ? '' : lastActiveUrl;
  });
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      isEditingUrl = false;
      const target = urlInput.value.trim();
      urlInput.blur();
      if (target) void api.navigate(target);
    } else if (e.key === 'Escape') {
      isEditingUrl = false;
      urlInput.value = lastActiveUrl === 'about:blank' ? '' : lastActiveUrl;
      urlInput.blur();
    }
  });

  copyBtn.addEventListener('click', async () => {
    const res = await api.copyUrl();
    if (res && res.ok) {
      copyBtn.textContent = '已复制 ✓';
      copyBtn.classList.add('copied');
      setTimeout(() => {
        copyBtn.textContent = '复制网址';
        copyBtn.classList.remove('copied');
      }, 1500);
    }
  });

  extBtn.addEventListener('click', () => void api.openExternal());

  document.querySelectorAll('.site-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const targetUrl = btn.getAttribute('data-url');
      if (!targetUrl) return;
      if (e.ctrlKey || e.metaKey) void api.createTab(targetUrl);
      else void api.navigate(targetUrl);
    });
  });

  api.onState(render);
  api.onFocusAddressBar(() => {
    urlInput.focus();
    urlInput.select();
  });
  void api.getState().then(render);
})();
</script>
</body>
</html>`;
}
