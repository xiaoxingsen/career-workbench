import { existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { dialog, ipcMain, shell } from 'electron';
import { getCanonicalUserDataPath } from '../data-path';
import { resolveMaterialFilePath } from '../material-path';
import type { JadeSettings, SettingsStore } from '../settings-store';

export function registerSettingsIpc(store: SettingsStore): void {
  ipcMain.handle('jade:settings:get', (): JadeSettings => store.get());

  ipcMain.handle('jade:settings:patch', (_event, patch: unknown): JadeSettings => {
    // The renderer is our own code, but it is still the untrusted side of this
    // boundary. normalizeSettings() inside patch() is what makes this safe.
    if (typeof patch !== 'object' || patch === null) {
      return store.get();
    }
    return store.patch(patch as Partial<JadeSettings>);
  });

  ipcMain.handle('jade:shell:open-data-dir', async (): Promise<void> => {
    await shell.openPath(getCanonicalUserDataPath());
  });

  ipcMain.handle('jade:shell:open-exports-dir', async (): Promise<void> => {
    const dir = join(getCanonicalUserDataPath(), 'career-exports');
    mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });

  ipcMain.handle('jade:shell:reveal-export', async (_event, rawName: unknown): Promise<boolean> => {
    const dir = join(getCanonicalUserDataPath(), 'career-exports');
    mkdirSync(dir, { recursive: true });
    const cleanName = typeof rawName === 'string' ? basename(rawName.trim()) : '';
    if (cleanName && cleanName !== '.' && cleanName !== '..') {
      const target = join(dir, cleanName);
      if (existsSync(target)) {
        shell.showItemInFolder(target);
        return true;
      }
    }
    await shell.openPath(dir);
    return true;
  });

  ipcMain.handle(
    'jade:shell:open-material-file',
    async (
      _event,
      rawInput: unknown,
    ): Promise<{ ok: boolean; resolvedPath?: string; error?: string; needsBaseDir?: boolean }> => {
      const input =
        rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
      const relPath = typeof input.relPath === 'string' ? input.relPath : '';
      const explicitBase =
        typeof input.baseDir === 'string' && input.baseDir.trim() ? input.baseDir.trim() : null;
      const effectiveBase = explicitBase ?? store.get().materialsBaseDir ?? null;
      const mode = input.mode === 'reveal' ? 'reveal' : 'open';

      const resolved = resolveMaterialFilePath(relPath, effectiveBase);
      if (!resolved.resolvedPath) {
        return {
          ok: false,
          needsBaseDir: true,
          error: '未在本机找到该原文件，请先点击「设置素材根目录」选择资料所在文件夹。',
        };
      }

      if (mode === 'reveal') {
        shell.showItemInFolder(resolved.resolvedPath);
        return { ok: true, resolvedPath: resolved.resolvedPath };
      }

      if (resolved.blockedForOpen) {
        return {
          ok: false,
          resolvedPath: resolved.resolvedPath,
          error: '出于安全限制，可执行程序/脚本仅支持在文件夹中定位，不支持直接打开运行。',
        };
      }

      const openErr = await shell.openPath(resolved.resolvedPath);
      if (openErr) {
        return {
          ok: false,
          resolvedPath: resolved.resolvedPath,
          error: openErr,
        };
      }
      return { ok: true, resolvedPath: resolved.resolvedPath };
    },
  );

  ipcMain.handle('jade:shell:pick-directory', async (): Promise<{ path: string | null }> => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择本地公司素材根目录',
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { path: null };
    }
    const chosen = result.filePaths[0]?.trim() || null;
    if (chosen) {
      store.patch({ materialsBaseDir: chosen });
    }
    return { path: chosen };
  });
}
