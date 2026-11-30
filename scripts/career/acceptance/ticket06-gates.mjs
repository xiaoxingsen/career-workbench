#!/usr/bin/env node
/**
 * Ticket 06: replay the packaging gate on every layer it has to guard.
 *
 * The gate is `scripts/career/acceptance/verify-installer-payload.mjs`, which
 * has to answer three ways:
 *
 *   0  every layer was read and none of them carries private payload
 *   1  a layer was read and carries payload
 *   2  a layer could not be read, so the answer is unknown
 *
 * This script builds the fixtures on the fly (a clean installer, an installer
 * with a résumé inside, one without app.asar, a truncated one, a directory
 * instead of an archive) and checks each answer. It also extracts the real
 * installer once and runs the four runtime imports from inside the packaged
 * tree, which is what a missing `semver` looked like from the outside.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoCandidate = resolve(scriptDir, '../../..');
const projectRoot = existsSync(join(repoCandidate, 'package.json')) ? repoCandidate : scriptDir;
const sameDirVerify = join(scriptDir, 'verify-installer-payload.mjs');
const verify = existsSync(sameDirVerify)
  ? sameDirVerify
  : join(projectRoot, 'scripts/career/acceptance/verify-installer-payload.mjs');
const sevenZip = findSevenZip();
const work = mkdtempSync(join(tmpdir(), 'cw-gates-'));

const results = [];
let failures = 0;

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} [${name}] ${detail}`);
}

function findSevenZip() {
  if (process.env.SEVEN_ZIP) return process.env.SEVEN_ZIP;
  const cache = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'electron-builder/Cache')
    : '';
  if (cache && existsSync(cache)) {
    for (const entry of readdirSync(cache)) {
      if (!entry.startsWith('7zip@')) continue;
      const inner = join(cache, entry);
      const dirs = readdirSync(inner).filter((item) => item.startsWith('7zip-win'));
      for (const dir of dirs) {
        const exe = join(inner, dir, 'bin', '7za.exe');
        if (existsSync(exe)) return exe;
      }
    }
  }
  return null;
}

/** Runs the gate and returns its exit code plus a short reason line. */
function gate(args, env = {}) {
  const out = spawnSync(process.execPath, [verify, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  const verdict = /✗|✓/.test(text) ? text.split('\n').filter((line) => line.trim()).slice(-1)[0] : '';
  return { code: out.status, text, verdict };
}

/** Builds a 7z archive of a prepared tree. */
function archive(tree, name) {
  const target = join(work, name);
  execFileSync(sevenZip, ['a', '-t7z', target, '*'], { cwd: tree, stdio: 'pipe' });
  return `${target}.7z`;
}

/** A minimal tree that looks like win-unpacked, so `--dir` can be pointed at it. */
function tree(name, { withAsar = true, withRésumé = false } = {}) {
  const root = join(work, name);
  mkdirSync(join(root, 'resources/standalone'), { recursive: true });
  writeFileSync(join(root, 'CareerWorkbench.exe'), 'x');
  writeFileSync(join(root, 'resources/standalone/server.js'), 'x');
  if (withAsar) {
    const asarSrc = join(dirname(cleanInstaller), 'win-unpacked/resources/app.asar');
    if (existsSync(asarSrc)) copyFileSync(asarSrc, join(root, 'resources/app.asar'));
    else writeFileSync(join(root, 'resources/app.asar'), 'x');
  }
  if (withRésumé) {
    mkdirSync(join(root, 'resources/standalone/data/career-exports'), { recursive: true });
    writeFileSync(join(root, 'resources/standalone/data/career-exports/私稿.docx'), 'x');
  }
  return root;
}

const flagVal = (flag) => {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? resolve(process.argv[idx + 1]) : null;
};
const positionalExe = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : null;
const cleanInstaller = flagVal('--exe') ?? positionalExe ?? (() => {
  const dir = join(projectRoot, 'release-next');
  const found = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.exe')).sort() : [];
  if (!found.length) throw new Error('no installer under release-next/ (pass --exe <path>)');
  return join(dir, found[found.length - 1]);
})();

if (!sevenZip) {
  console.error('no 7za.exe found — the gate cannot be replayed here');
  process.exit(2);
}

// 1–2: the shipped installer and the unpacked tree are clean.
{
  const { code, verdict } = gate(['--exe', cleanInstaller]);
  record('最终 EXE 干净', code === 0, `退出码 ${code}；${verdict}`);
}
{
  const unpackedArgIdx = process.argv.indexOf('--dir');
  const dir = unpackedArgIdx >= 0
    ? resolve(process.argv[unpackedArgIdx + 1])
    : join(dirname(cleanInstaller), 'win-unpacked');
  const { code, verdict } = existsSync(dir)
    ? gate(['--dir', dir])
    : { code: 2, verdict: `✗ missing win-unpacked at ${dir}` };
  record('unpacked 目录干净', code === 0, `退出码 ${code}；${verdict}`);
}

// 3: a résumé inside the standalone tree is a hit.
{
  const cleaned = tree('with-resume', { withRésumé: true });
  const { code, verdict } = gate(['--dir', cleaned]);
  record('目录里有 docx 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}
{
  const file = archive(tree('with-resume-arc', { withRésumé: true }), 'with-resume');
  const { code, verdict } = gate(['--exe', file]);
  record('归档里有 docx 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 4: a database left behind is a hit too.
{
  const root = tree('with-db');
  writeFileSync(join(root, 'resources/standalone/jade.db'), 'x');
  const { code, verdict } = gate(['--dir', root]);
  record('目录里有 db 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 5: a nested build tree inside the payload is a hit.
{
  const root = tree('with-release');
  mkdirSync(join(root, 'resources/standalone/release/win-unpacked'), { recursive: true });
  writeFileSync(join(root, 'resources/standalone/release/win-unpacked/CareerWorkbench.exe'), 'x');
  const { code, verdict } = gate(['--dir', root]);
  record('目录里有 nested release 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 6: an archive whose ASAR is missing cannot be fully read.
{
  const root = tree('no-asar', { withAsar: false });
  const file = archive(root, 'no-asar');
  const { code, verdict } = gate(['--exe', file]);
  record('缺 app.asar 判定为无法检查', code === 2, `退出码 ${code}；${verdict}`);
}

// 7: a truncated archive cannot be read.
{
  const source = readFileSync(join(tree('truncated-src'), 'CareerWorkbench.exe'));
  const half = join(work, 'truncated.exe');
  const full = join(work, 'truncated-full.7z');
  execFileSync(sevenZip, ['a', '-t7z', join(work, 'truncated-full'), '*'], {
    cwd: tree('truncated-src'),
    stdio: 'pipe',
  });
  writeFileSync(half, readFileSync(full.endsWith('.7z') ? full : `${full}.7z`).subarray(0, 200 * 1024));
  void source;
  const { code, verdict } = gate(['--exe', half]);
  record('截断归档判定为无法检查', code === 2, `退出码 ${code}；${verdict}`);
}

// 8: an empty directory is not a payload shape we understand.
{
  const empty = join(work, 'empty');
  mkdirSync(empty, { recursive: true });
  const { code, verdict } = gate(['--dir', empty]);
  record('空目录判定为无法检查', code === 2, `退出码 ${code}；${verdict}`);
}

// 9: a path with spaces and Chinese characters has to work the same way.
{
  const target = join(work, '中文 目录 测试');
  mkdirSync(target, { recursive: true });
  const copy = join(target, '安装 包.exe');
  cpSync(cleanInstaller, copy);
  const { code, verdict } = gate(['--exe', copy]);
  record('中文与空格路径', code === 0, `退出码 ${code}；${verdict}`);
}

// 10: a relative path resolves against the repository, not the shell's cwd.
{
  const rel = 'release-next/' + cleanInstaller.split(/[\\/]/).pop();
  const out = spawnSync(process.execPath, [verify, '--exe', rel], {
    cwd: tmpdir(),
    encoding: 'utf8',
    env: process.env,
  });
  record('相对路径与外来 cwd', out.status === 0, `退出码 ${out.status}；从 ${tmpdir()} 调用`);
}

// 11: when the tool itself is missing the answer is unknown, never "clean".
{
  const out = spawnSync(process.execPath, [verify, '--exe', cleanInstaller], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, SEVEN_ZIP: join(work, 'missing-7za.exe'), PATH: join(work, 'no-tools') },
  });
  record('缺 7za 判定为无法检查', out.status === 2, `退出码 ${out.status}`);
}

// 12: the four runtime probes, run from inside the shipped tree.
{
  const extract = join(work, 'unpacked');
  mkdirSync(extract, { recursive: true });
  execFileSync(sevenZip, ['x', cleanInstaller, `-o${extract}`, '-y'], { stdio: 'pipe' });
  const standalone = join(extract, 'resources/standalone');
  const exe = join(extract, 'CareerWorkbench.exe');
  const probe = "await import('puppeteer-core'); await import('@puppeteer/browsers'); await import('semver'); await import('better-sqlite3'); console.log('probe-ok')";
  const out = spawnSync(exe, ['--input-type=module', '-e', probe], {
    cwd: standalone,
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  record('四探针可从包内导入', (out.stdout ?? '').includes('probe-ok'), `退出码 ${out.status}；${(out.stdout ?? '').trim().split('\n').pop()}`);
  const size = statSync(join(extract, 'resources/app.asar')).size;
  record('app.asar 已解出', size > 0, `${size} 字节`);
}

// 13: a leftover WAL/SHM pair is the same leak as the database itself.
{
  const root = tree('with-wal');
  writeFileSync(join(root, 'resources/standalone/jade.db-wal'), 'x');
  const { code, verdict } = gate(['--dir', root]);
  record('目录里有 db-wal 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 14: a PDF export in the archive is a hit, not just .docx.
{
  const root = tree('with-pdf');
  mkdirSync(join(root, 'resources/standalone/exports'), { recursive: true });
  writeFileSync(join(root, 'resources/standalone/exports/稿.pdf'), 'x');
  const file = archive(root, 'with-pdf');
  const { code, verdict } = gate(['--exe', file]);
  record('归档里有 pdf 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 15: a path that is not there is unknown, never clean.
{
  const { code, verdict } = gate(['--exe', join(work, 'does-not-exist.exe')]);
  record('不存在的路径判定为无法检查', code === 2, `退出码 ${code}；${verdict}`);
}

// 16: the delivery folder itself must never ship.
{
  const root = tree('with-delivery');
  mkdirSync(join(root, 'resources/standalone/交付'), { recursive: true });
  writeFileSync(join(root, 'resources/standalone/交付/索引.md'), 'x');
  const { code, verdict } = gate(['--dir', root]);
  record('目录里有交付目录判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 17: nested release-next inside the payload is a hit as well.
{
  const root = tree('with-release-next');
  mkdirSync(join(root, 'resources/standalone/release-next/win-unpacked'), { recursive: true });
  writeFileSync(join(root, 'resources/standalone/release-next/win-unpacked/x.exe'), 'x');
  const file = archive(root, 'with-release-next');
  const { code, verdict } = gate(['--exe', file]);
  record('归档里有 nested release-next 判定为违规', code === 1, `退出码 ${code}；${verdict}`);
}

// 18: --dir pointed at a file is a misuse the gate answers as unknown.
{
  const { code, verdict } = gate(['--dir', cleanInstaller]);
  record('--dir 指向文件判定为无法检查', code === 2, `退出码 ${code}；${verdict}`);
}

const report = {
  generatedAt: new Date().toISOString(),
  installer: cleanInstaller,
  sevenZip,
  passed: results.filter((item) => item.ok).length,
  failed: failures,
  results,
};
writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2));
const outDir = flagVal('--out') ?? (process.argv[3] && !process.argv[3].startsWith('--') ? resolve(process.argv[3]) : join(work, 'out-report'));
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
console.log(`\n${results.length - failures}/${results.length} 通过 → ${join(outDir, 'report.json')}`);
rmSync(work, { recursive: true, force: true });
process.exit(failures === 0 ? 0 : 1);
