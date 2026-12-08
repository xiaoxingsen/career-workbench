import { contextBridge, ipcRenderer } from 'electron';

export interface DiscoveryBrowserTabSnapshot {
  id: string;
  title: string;
  url: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface DiscoveryBrowserSnapshot {
  tabs: DiscoveryBrowserTabSnapshot[];
  activeTabId: string | null;
}

const discoveryBrowser = {
  getState: (): Promise<DiscoveryBrowserSnapshot> =>
    ipcRenderer.invoke('jade:discovery-browser:get-state'),
  createTab: (url?: string): Promise<DiscoveryBrowserSnapshot> =>
    ipcRenderer.invoke('jade:discovery-browser:create-tab', url),
  activateTab: (tabId: string): Promise<DiscoveryBrowserSnapshot> =>
    ipcRenderer.invoke('jade:discovery-browser:activate-tab', tabId),
  closeTab: (tabId: string): Promise<DiscoveryBrowserSnapshot> =>
    ipcRenderer.invoke('jade:discovery-browser:close-tab', tabId),
  navigate: (url: string): Promise<DiscoveryBrowserSnapshot> =>
    ipcRenderer.invoke('jade:discovery-browser:navigate', url),
  goBack: (): Promise<void> => ipcRenderer.invoke('jade:discovery-browser:back'),
  goForward: (): Promise<void> => ipcRenderer.invoke('jade:discovery-browser:forward'),
  reload: (): Promise<void> => ipcRenderer.invoke('jade:discovery-browser:reload'),
  stop: (): Promise<void> => ipcRenderer.invoke('jade:discovery-browser:stop'),
  copyUrl: (): Promise<{ ok: boolean; url: string }> =>
    ipcRenderer.invoke('jade:discovery-browser:copy-url'),
  openExternal: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('jade:discovery-browser:open-external'),
  onState: (callback: (state: DiscoveryBrowserSnapshot) => void): (() => void) => {
    const listener = (_event: unknown, state: DiscoveryBrowserSnapshot) => callback(state);
    ipcRenderer.on('jade:discovery-browser:state', listener);
    return () => ipcRenderer.removeListener('jade:discovery-browser:state', listener);
  },
  onFocusAddressBar: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on('jade:discovery-browser:focus-address', listener);
    return () => ipcRenderer.removeListener('jade:discovery-browser:focus-address', listener);
  },
};

contextBridge.exposeInMainWorld('discoveryBrowser', discoveryBrowser);
