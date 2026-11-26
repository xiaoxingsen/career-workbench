#!/usr/bin/env node
/**
 * Audit a Windows installer for personal data before it ships.
 *
 * Why this exists: the 714b19e installer sealed four of the author's real
 * resumes into the product. `next build` mirrors the project tree into
 * `.next/standalone`, the author's `data/` and `release/` directories came
 * along, and `extraResources` copied the tree wholesale — 12 DOCX and 12 PDF
 * paths, half of them duplicated inside a nested `win-unpacked`.
 *
 * The packaging config now filters those paths and re-checks the packaged tree
 * (see `assertNoPrivatePayload` in config/electron-builder.config.cjs). This
 * script is the independent, post-build check: it reads the FINISHED installer,
 * not the build inputs, so a config regression cannot hide behind a green log.
 *
 * Usage:
 *   node scripts/career/acceptance/verify-installer-payload.mjs
 *   node scripts/career/acceptance/verify-installer-payload.mjs --exe release/CareerWorkbench-0.1.0-win-x64-setup.exe
 *   node scripts/career/acceptance/verify-installer-payload.mjs --dir release/win-unpacked
 *
 * Exit codes: 0 clean, 1 violations found, 2 could not inspect (not a pass).
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root: this script lives in <repo>/scripts/career/acceptance/. */
const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

const FORBIDDEN_DIRS = ['data', 'release', 'release-next', 'release-old', 'win-unpacked', '交付'];
const FORBIDDEN_EXTENSIONS = ['.db', '.db-wal', '.db-shm', '.docx', '.doc', '.pdf'];

function parseArgs(argv) {
  const args = { exe: null, dir: null, keepTemp: false };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--exe') args.exe = argv[++i];
    else if (arg === '--dir') args.dir = argv[++i];
    else if (arg === '--keep-temp') args.keepTemp = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: verify-installer-payload.mjs [--exe <installer.exe>] [--dir <win-unpacked>]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return args;
}

/** Newest `release-<something>/CareerWorkbench-*-setup.exe`, so the caller can omit the path. */
function findNewestInstaller(projectDir) {
  const candidates = [];
  for (const dir of readdirSync(projectDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    if (!/^release/.test(dir.name)) continue;
    const dirPath = join(projectDir, dir.name);
    for (const file of readdirSync(dirPath, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      if (!/^CareerWorkbench-.*-setup\.exe$/i.test(file.name)) continue;
      const full = join(dirPath, file.name);
      candidates.push({ path: full, mtime: statSync(full).mtimeMs });
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.path ?? null;
}

/**
 * Locate a 7-Zip binary. electron-builder keeps its own copy in the build
 * cache; falling back to a system install keeps the check usable elsewhere.
 */
function find7za() {
  if (process.env.SEVEN_ZIP) return process.env.SEVEN_ZIP;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const cache = join(localAppData, 'electron-builder', 'Cache');
    if (existsSync(cache)) {
      for (const dir of readdirSync(cache)) {
        if (!/^7zip/.test(dir)) continue;
        const cacheDir = join(cache, dir);
        for (const inner of readdirSync(cacheDir)) {
          const candidate = join(cacheDir, inner, 'bin', '7za.exe');
          if (existsSync(candidate)) return candidate;
        }
      }
    }
    for (const candidate of [
      join(localAppData, 'Programs', '7-Zip', '7z.exe'),
      'C:/Program Files/7-Zip/7z.exe',
    ]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * A path segment named `data` is only interesting where the app's own tree puts
 * it: `node_modules/caniuse-lite/data/...` is a shipped dependency, not the
 * author's database and exports. So directory rules apply to the project-level
 * entries inside `standalone/` (and to the archive root), never to anything
 * below `node_modules/`.
 */
function forbiddenReason(relPath) {
  const normalized = relPath.replace(/^\.\//, '');
  const parts = normalized.split('/');
  const inNodeModules = parts.includes('node_modules');
  const lower = normalized.toLowerCase();

  if (!inNodeModules) {
    const standaloneAt = parts.indexOf('standalone');
    const projectLevel = standaloneAt >= 0 ? parts.slice(0, standaloneAt + 2) : parts;
    for (const dir of FORBIDDEN_DIRS) {
      if (projectLevel.includes(dir) && parts[parts.length - 1] !== dir) return `${dir}/ directory`;
      if (projectLevel.includes(dir)) return `${dir}/ directory`;
    }
    for (const ext of FORBIDDEN_EXTENSIONS) {
      if (lower.endsWith(ext)) return `${ext} file`;
    }
  }
  return null;
}

function collectViolations(paths) {
  const violations = [];
  for (const relPath of paths) {
    const normalized = relPath.split('\\').join('/');
    const reason = forbiddenReason(normalized);
    if (reason) violations.push({ path: normalized, reason });
  }
  return violations;
}

/** `7za l -slt` gives one `Path = …` line per entry (dirs end with a separator). */
function listArchive(sevenZip, archivePath) {
  const output = execFileSync(sevenZip, ['l', '-slt', archivePath], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  const paths = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^Path = (.+)$/.exec(line);
    if (!match) continue;
    // The listing repeats the archive's own path (an absolute Windows path, so
    // it contains the output directory name) — that is not an entry.
    if (/^[A-Za-z]:[\\/]/.test(match[1])) continue;
    paths.push(match[1]);
  }
  return paths;
}

function listDirectory(root) {
  const paths = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      paths.push(rel);
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  return paths;
}

function sha256(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function report(label, violations) {
  if (violations.length === 0) {
    console.log(`  ✓ ${label}: clean`);
    return true;
  }
  console.log(`  ✗ ${label}: ${violations.length} forbidden entr(y/ies)`);
  for (const violation of violations.slice(0, 20)) {
    console.log(`      ${violation.path}  ← ${violation.reason}`);
  }
  if (violations.length > 20) console.log(`      …and ${violations.length - 20} more`);
  return false;
}

function main() {
  const args = parseArgs(process.argv);
  const projectDir = process.cwd();
  const target = args.exe ?? args.dir ?? findNewestInstaller(projectDir);

  if (target === null) {
    console.error('✗ no installer found — pass --exe <path> or --dir <win-unpacked>');
    process.exit(2);
  }
  if (!existsSync(target)) {
    console.error(`✗ target does not exist: ${target}`);
    process.exit(2);
  }

  const size = statSync(target).size;
  console.log(`auditing ${target} (${size.toLocaleString('en-US')} bytes)`);

  let clean = true;

  if (target.toLowerCase().endsWith('.exe')) {
    const sevenZip = find7za();
    if (sevenZip === null) {
      console.error('✗ no 7-Zip binary found — set SEVEN_ZIP to audit the installer');
      process.exit(2);
    }
    console.log(`  7-Zip: ${sevenZip}`);
    const entries = listArchive(sevenZip, target);
    console.log(`  archive entries: ${entries.length}`);
    clean = report('installer payload', collectViolations(entries)) && clean;

    // app.asar is a single opaque file to 7-Zip; unpack it and list its tree.
    const tempDir = mkdtempSync(join(tmpdir(), 'career-payload-'));
    try {
      execFileSync(sevenZip, ['e', target, '-o' + tempDir, 'resources/app.asar', '-y'], {
        stdio: 'ignore',
      });
      const asarPath = join(tempDir, 'app.asar');
      if (!existsSync(asarPath)) {
        console.log('  ! resources/app.asar not found inside the archive — asar check skipped');
      } else {
        // Run the CLI through this Node, not the .cmd shim: spawning a .cmd without a
        // shell is what made the first audit run die with ENOENT on Windows.
        const asarOutput = execFileSync(
          process.execPath,
          [join(projectRoot, 'node_modules/@electron/asar/bin/asar.js'), 'list', asarPath],
          { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 },
        );
        const asarPaths = asarOutput.split(/\r?\n/).filter(Boolean);
        clean = report('app.asar', collectViolations(asarPaths)) && clean;
      }
    } finally {
      if (!args.keepTemp) rmSync(tempDir, { recursive: true, force: true });
    }

    console.log(`  sha256: ${sha256(target)}`);
  } else {
    const entries = listDirectory(target).map((entry) =>
      entry.startsWith('resources/') ? entry : `resources/${entry}`,
    );
    clean = report(basename(target), collectViolations(entries)) && clean;
  }

  if (clean) {
    console.log('✓ payload clean — no databases, resumes or nested build outputs');
    process.exit(0);
  }
  console.error('✗ payload carries private data — do not ship this build');
  process.exit(1);
}

main();
