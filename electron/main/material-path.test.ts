import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inferMaterialsBaseDir, resolveMaterialFilePath } from './material-path';

describe('material-path resolution and base directory inference', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempWorkspace() {
    const root = mkdtempSync(join(tmpdir(), 'career-mat-path-'));
    dirs.push(root);
    return root;
  }

  it('resolves absolute paths and blocks dangerous executable extensions for open mode', () => {
    const root = makeTempWorkspace();
    const docPath = join(root, 'notes.md');
    const batPath = join(root, 'run.bat');
    writeFileSync(docPath, '# hello', 'utf8');
    writeFileSync(batPath, '@echo off', 'utf8');

    expect(resolveMaterialFilePath(docPath)).toEqual({
      resolvedPath: docPath,
      blockedForOpen: false,
    });
    expect(resolveMaterialFilePath(batPath)).toEqual({
      resolvedPath: batPath,
      blockedForOpen: true,
    });
    expect(resolveMaterialFilePath(join(root, 'missing.md')).resolvedPath).toBeNull();
  });

  it('probes up to 5 ancestor folders when relPath is relative to a workspace root above baseDir', () => {
    const root = makeTempWorkspace();
    const indexDir = join(root, '05_deliverables', 'materials_pool');
    const docDir = join(root, '02_kb', 'slides');
    mkdirSync(indexDir, { recursive: true });
    mkdirSync(docDir, { recursive: true });

    const docFile = join(docDir, 'guide.xlsx');
    writeFileSync(docFile, 'stub', 'utf8');
    const rel = join('02_kb', 'slides', 'guide.xlsx');

    const res = resolveMaterialFilePath(rel, indexDir);
    expect(res).toEqual({
      resolvedPath: docFile,
      blockedForOpen: false,
    });

    const indexPath = join(indexDir, 'company_materials_index.json');
    writeFileSync(indexPath, '{}', 'utf8');
    expect(inferMaterialsBaseDir(indexPath, ['missing.pdf', rel])).toBe(root);
  });
});
