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
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root: this script lives in <repo>/scripts/career/acceptance/. */
const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

const FORBIDDEN_DIRS = ['data', 'release', 'release-next', 'release-old', 'win-unpacked', '交付', '.git'];
const FORBIDDEN_EXTENSIONS = ['.db', '.db-wal', '.db-shm', '.sqlite', '.sqlite3', '.sqlite-wal', '.sqlite-shm', '.docx', '.doc', '.pdf'];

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

  // Forbidden files (.docx/.pdf/.db/.sqlite*) are disallowed anywhere, including inside node_modules.
  for (const ext of FORBIDDEN_EXTENSIONS) {
    if (lower.endsWith(ext)) return `${ext} file`;
  }
  if (!inNodeModules) {
    // Forbidden directories anywhere outside node_modules (catches nested win-unpacked/release at any depth).
    for (const dir of FORBIDDEN_DIRS) {
      if (parts.includes(dir)) return `${dir}/ directory`;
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

/**
 * `7za l -slt` gives one `Path = …` line per entry (directories end with a
 * separator), preceded by a block describing the archive itself.
 *
 * That preamble is the trap: its `Path =` is the archive's own path, so auditing
 * `release-next/…-setup.exe` with a relative path made the auditor report a
 * `release-next/` directory inside a perfectly clean installer. The 2026-11-26
 * review hit it as "the same build produced opposite conclusions". So the entry
 * list starts after the dashed separator, and the archive path is dropped even if
 * a tool ever repeats it later.
 */
function listArchive(sevenZip, archivePath) {
  let output;
  try {
    output = execFileSync(sevenZip, ['l', '-slt', archivePath], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    console.error(`✗ could not list the archive with 7-Zip: ${error?.message ?? error}`);
    process.exit(2);
  }
  const lines = output.split(/\r?\n/);
  const separator = lines.findIndex((line) => /^-{5,}$/.test(line.trim()));
  const body = separator >= 0 ? lines.slice(separator + 1) : lines;
  const archiveName = basename(archivePath);
  const paths = [];
  for (const line of body) {
    const match = /^Path = (.*)$/.exec(line);
    if (!match) continue;
    const value = match[1].trim();
    if (!value) continue;
    if (value === archivePath || basename(value) === archiveName) continue;
    paths.push(value);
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

/**
 * Checks that could not run at all (missing 7-Zip, unreadable asar). These are
 * never a pass, but they must not mask violations found in the layers that DID
 * run: an archive with a private DOCX and no readable app.asar is a violation
 * (exit 1), not "could not inspect" (exit 2).
 */
const inspectionFailures = [];

function cannotInspect(message) {
  console.error(`✗ ${message}`);
  inspectionFailures.push(message);
  return false;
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

/**
 * Inspect `resources/app.asar` inside the installer.
 *
 * The asar is one opaque file to 7-Zip, so it is unpacked and listed with
 * @electron/asar. Returns true when listed and clean, false when it carries
 * violations, null when it could not be inspected at all.
 */
function auditExtractedAsar(asarPath) {
  if (!existsSync(asarPath)) {
    cannotInspect('resources/app.asar not found — cannot inspect the app bundle');
    return null;
  }
  const asarCli = join(projectRoot, 'node_modules/@electron/asar/bin/asar.js');
  if (!existsSync(asarCli)) {
    cannotInspect(`asar CLI missing at ${asarCli} — run \`pnpm install\``);
    return null;
  }
  let listing;
  try {
    listing = execFileSync(process.execPath, [asarCli, 'list', asarPath], {
      encoding: 'utf8',
      shell: false,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    cannotInspect(`could not list app.asar: ${error?.message ?? error}`);
    return null;
  }
  const asarPaths = listing.split(/\r?\n/).filter(Boolean);
  return report('app.asar', collectViolations(asarPaths));
}

function auditAsarBundle(sevenZip, target, keepTemp, entries = []) {
  const tempDir = mkdtempSync(join(tmpdir(), 'career-payload-'));
  try {
    try {
      execFileSync(sevenZip, ['e', target, '-o' + tempDir, 'resources/app.asar', '-y'], {
        stdio: 'ignore',
      });
    } catch {
      // Fall through to nested NSIS archive check or existence check.
    }

    const asarPath = join(tempDir, 'app.asar');
    if (existsSync(asarPath)) {
      return auditExtractedAsar(asarPath);
    }

    // System 7z.exe inspecting an NSIS installer exposes `$PLUGINSDIR/app-64.7z` instead of `resources/app.asar`.
    const nestedArc = entries.find((entry) => /(^|[\\/])app-(?:64|32)\.7z$/i.test(entry));
    if (nestedArc) {
      try {
        execFileSync(sevenZip, ['e', target, '-o' + tempDir, nestedArc, '-y'], { stdio: 'ignore' });
      } catch {
        // handled below
      }
      const nestedFile = join(tempDir, basename(nestedArc));
      if (existsSync(nestedFile)) {
        const innerEntries = listArchive(sevenZip, nestedFile);
        const innerClean = report('nested payload', collectViolations(innerEntries));
        const innerAsarClean = auditAsarBundle(sevenZip, nestedFile, keepTemp, innerEntries);
        if (innerAsarClean === null) return null;
        return innerClean && innerAsarClean;
      }
    }

    cannotInspect('resources/app.asar not found inside the archive — cannot inspect the app bundle');
    return null;
  } finally {
    if (!keepTemp) rmSync(tempDir, { recursive: true, force: true });
  }
}

function main() {
  const args = parseArgs(process.argv);
  const requested = args.exe ?? args.dir ?? findNewestInstaller(projectRoot);

  if (requested === null) {
    console.error('✗ no installer found — pass --exe <path> or --dir <win-unpacked>');
    process.exit(2);
  }
  // Always absolute: a relative path reaches 7-Zip as-is and the archive lists
  // itself under that relative name, which is exactly the false positive above.
  const target = isAbsolute(requested) ? requested : resolve(projectRoot, requested);

  if (!existsSync(target)) {
    console.error(`✗ target does not exist: ${target}`);
    process.exit(2);
  }

  // `--dir` names a directory. Answering for a file would be a guess about the
  // caller's intent, and a guess that reads clean is the worst kind.
  if (args.dir && !statSync(target).isDirectory()) {
    console.error(`✗ --dir expects a directory: ${target}`);
    process.exit(2);
  }

  const size = statSync(target).size;
  console.log(`auditing ${target} (${size.toLocaleString('en-US')} bytes)`);

  let clean = true;

  // A directory is audited by walking it; anything else is an archive, whatever
  // its extension. Synthetic fixtures in the gate replay are named `*.7z`.
  if (!statSync(target).isDirectory()) {
    const sevenZip = find7za();
    if (sevenZip === null) {
      console.error('✗ no 7-Zip binary found — set SEVEN_ZIP to audit the installer');
      process.exit(2);
    }
    console.log(`  7-Zip: ${sevenZip}`);
    const entries = listArchive(sevenZip, target);
    console.log(`  archive entries: ${entries.length}`);
    clean = report('installer payload', collectViolations(entries)) && clean;

    // null = could not inspect (already recorded); do not turn that into a
    // "carries private data" claim, and never into a pass either.
    const asarClean = auditAsarBundle(sevenZip, target, args.keepTemp, entries);
    if (asarClean === false) clean = false;

    console.log(`  sha256: ${sha256(target)}`);
  } else {
    const listing = listDirectory(target);
    if (listing.length === 0) {
      cannotInspect(`${target} is empty — nothing to inspect`);
    }
    const entries = listing.map((entry) =>
      entry.startsWith('resources/') ? entry : `resources/${entry}`,
    );
    clean = report(basename(target), collectViolations(entries)) && clean;
    if (listing.length > 0) {
      const dirAsarClean = auditExtractedAsar(join(target, 'resources', 'app.asar'));
      if (dirAsarClean === false) clean = false;
    }
  }

  if (!clean) {
    console.error('✗ payload carries private data — do not ship this build');
    process.exit(1);
  }
  if (inspectionFailures.length > 0) {
    console.error(`✗ payload looks clean but ${inspectionFailures.length} check(s) could not run — not a pass`);
    process.exit(2);
  }
  console.log('✓ payload clean — no databases, resumes or nested build outputs');
  process.exit(0);
}

main();
