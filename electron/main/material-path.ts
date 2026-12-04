import { existsSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';

export const BLOCKED_OPEN_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.ps1',
  '.vbs',
  '.js',
  '.jse',
  '.wsf',
  '.scr',
  '.pif',
  '.hta',
  '.reg',
]);

export interface ResolveMaterialPathResult {
  resolvedPath: string | null;
  blockedForOpen: boolean;
  reason?: string;
}

function cleanPathInput(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, '').trim();
}

function isBlockedExtension(targetPath: string): boolean {
  const ext = extname(targetPath).toLowerCase();
  return Boolean(ext) && BLOCKED_OPEN_EXTENSIONS.has(ext);
}

/**
 * Resolves a material's `relPath` against either an absolute path or a configured base directory
 * (probing up to 5 ancestor directories because index files often sit in a subfolder like
 * `05_交付成果/母简历与公司素材池/` while `relPath` is relative to the workspace root).
 */
export function resolveMaterialFilePath(
  relPath: string,
  baseDir?: string | null,
): ResolveMaterialPathResult {
  const cleanRel = cleanPathInput(relPath || '');
  if (!cleanRel) {
    return { resolvedPath: null, blockedForOpen: false, reason: '缺少文件路径' };
  }

  if (isAbsolute(cleanRel)) {
    if (existsSync(cleanRel)) {
      return {
        resolvedPath: cleanRel,
        blockedForOpen: isBlockedExtension(cleanRel),
      };
    }
    return {
      resolvedPath: null,
      blockedForOpen: isBlockedExtension(cleanRel),
      reason: `未在本机找到文件：${cleanRel}`,
    };
  }

  const cleanBase = cleanPathInput(baseDir || '');
  if (!cleanBase) {
    return {
      resolvedPath: null,
      blockedForOpen: isBlockedExtension(cleanRel),
      reason: '尚未设置本地素材根目录，无法解析相对路径',
    };
  }

  let currentDir = resolve(cleanBase);
  for (let depth = 0; depth <= 5; depth++) {
    const candidate = resolve(currentDir, cleanRel);
    if (existsSync(candidate)) {
      return {
        resolvedPath: candidate,
        blockedForOpen: isBlockedExtension(candidate),
      };
    }
    const parent = dirname(currentDir);
    if (!parent || parent === currentDir) break;
    currentDir = parent;
  }

  return {
    resolvedPath: null,
    blockedForOpen: isBlockedExtension(cleanRel),
    reason: `在素材根目录及其上层目录未找到：${cleanRel}`,
  };
}

/**
 * Infers the root directory for material attachments when importing a local JSON index file.
 * Walks up to 5 parent folders from the index file directory looking for the first folder where
 * any sample `relPath` resolves on disk.
 */
export function inferMaterialsBaseDir(
  indexFilePath: string,
  sampleRelPaths: string[],
): string | null {
  const cleanIndex = cleanPathInput(indexFilePath || '');
  if (!cleanIndex) return null;

  const startDir = dirname(resolve(cleanIndex));
  const samples = sampleRelPaths.map(cleanPathInput).filter((p) => Boolean(p) && !isAbsolute(p));

  let currentDir = startDir;
  for (let depth = 0; depth <= 5; depth++) {
    for (const rel of samples) {
      if (existsSync(resolve(currentDir, rel))) {
        return currentDir;
      }
    }
    const parent = dirname(currentDir);
    if (!parent || parent === currentDir) break;
    currentDir = parent;
  }

  return startDir;
}
