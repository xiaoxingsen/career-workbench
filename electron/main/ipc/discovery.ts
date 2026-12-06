import { type BrowserWindow, ipcMain } from 'electron';
import type {
  ElectronDeliveryRequest,
  ElectronDeliveryResult,
} from '../discovery/delivery-scripts';
import type { DiscoveryManager } from '../discovery/manager';
import type {
  DiscoveryProgressEvent,
  LiveCaptureInput,
  LiveSearchInput,
  LiveSearchResult,
  PlatformSessionInfo,
} from '../discovery/types';

export function registerDiscoveryIpc(
  manager: DiscoveryManager,
  getMainWindow: () => BrowserWindow | null,
): void {
  manager.setProgressListener((event: DiscoveryProgressEvent) => {
    const win = getMainWindow();
    if (!win) return;
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('jade:discovery:progress', event);
      }
    } catch {
      // Ignore transient IPC errors if main window is closing or disposed
    }
  });

  ipcMain.handle(
    'jade:discovery:session-status',
    async (_event, platforms: unknown): Promise<PlatformSessionInfo[]> => {
      const list = Array.isArray(platforms)
        ? platforms.map((item) => String(item ?? '').trim()).filter(Boolean)
        : ['boss', 'liepin'];
      return manager.getSessionStatus(list);
    },
  );

  ipcMain.handle(
    'jade:discovery:open-login',
    async (_event, input: unknown): Promise<PlatformSessionInfo> => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      return manager.openLoginWindow({
        platform: typeof payload.platform === 'string' ? payload.platform : 'boss',
        url: typeof payload.url === 'string' ? payload.url : undefined,
      });
    },
  );

  ipcMain.handle('jade:discovery:clear-session', async (_event, platform: unknown): Promise<void> => {
    await manager.clearSession(typeof platform === 'string' ? platform : 'boss');
  });

  ipcMain.handle(
    'jade:discovery:run-search',
    async (_event, input: unknown): Promise<LiveSearchResult> => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      const searchInput: LiveSearchInput = {
        platform: typeof payload.platform === 'string' ? payload.platform : 'boss',
        keyword: typeof payload.keyword === 'string' ? payload.keyword : '',
        city: typeof payload.city === 'string' ? payload.city : undefined,
        maxCount: typeof payload.maxCount === 'number' ? payload.maxCount : 15,
        enrichDetails: payload.enrichDetails !== false,
        customBaseUrl: typeof payload.customBaseUrl === 'string' ? payload.customBaseUrl : undefined,
      };
      return manager.runSearch(searchInput);
    },
  );

  ipcMain.handle(
    'jade:discovery:capture-page',
    async (_event, input: unknown): Promise<LiveSearchResult> => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      const captureInput: LiveCaptureInput = {
        platform: typeof payload.platform === 'string' ? payload.platform : undefined,
        enrichDetails: payload.enrichDetails !== false,
        customBaseUrl: typeof payload.customBaseUrl === 'string' ? payload.customBaseUrl : undefined,
      };
      return manager.captureCurrentPage(captureInput);
    },
  );

  ipcMain.handle('jade:discovery:abort', (): void => {
    manager.abortSearch();
  });

  ipcMain.handle(
    'jade:discovery:execute-delivery',
    async (_event, input: unknown): Promise<ElectronDeliveryResult> => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      const req: ElectronDeliveryRequest = {
        platform: typeof payload.platform === 'string' ? payload.platform : 'boss',
        url: typeof payload.url === 'string' ? payload.url : '',
        mode:
          payload.mode === 'semi_auto' || payload.mode === 'auto' ? payload.mode : 'dry_run',
        greeting: typeof payload.greeting === 'string' ? payload.greeting : undefined,
        greetingPolicy:
          payload.greetingPolicy === 'custom_message' ||
          payload.greetingPolicy === 'app_preset' ||
          payload.greetingPolicy === 'manual_only'
            ? payload.greetingPolicy
            : undefined,
        repeatChat: typeof payload.repeatChat === 'boolean' ? payload.repeatChat : false,
      };
      return manager.executeDeliveryTask(req);
    },
  );
}
