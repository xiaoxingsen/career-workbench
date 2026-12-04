// electron-builder configuration for the JadeAI desktop client.
//
// Layout contract with the main process (electron/main/app-paths.ts):
//   resolveResourceFile(...s)      -> join(process.resourcesPath, ...s)
//   resolveMigrationsDirectory()   -> <Resources>/drizzle/migrations
//   resolveNextServerCommand(prod) -> <Resources>/standalone/server.js
// Every extraResources entry below exists to satisfy one of those, so a rename
// here breaks startup at runtime rather than at build time. Keep them in sync.

const { execFileSync } = require('node:child_process');
const { cpSync, existsSync, readdirSync, rmSync, statSync } = require('node:fs');
const { join, relative, sep } = require('node:path');

/**
 * Files that must never ride inside an installer.
 *
 * The standalone output is a copy of the project tree, so anything the app
 * WRITES while it runs can be picked up by the next build: a local SQLite
 * database, the Word/PDF drafts it exported, a nested packaging output. An
 * independent review found exactly that on 2026-11-26 — the 714b19e installer
 * shipped four of the author's real resumes (12 DOCX and 12 PDF paths, half of
 * them duplicated inside a nested win-unpacked tree).
 *
 * Two independent layers enforce this, because a filter is easy to lose:
 *   - EXTRA_RESOURCES_FILTER drops the paths while copying;
 *   - assertNoPrivatePayload() re-scans the packaged tree afterwards and fails
 *     the build if anything slipped through (a new extraResources entry, a
 *     changed Next output layout, a hand-run `cp`).
 */
const FORBIDDEN_DIRS = ['data', 'release', 'release-next', 'release-old', 'win-unpacked', '交付', '.git'];
const FORBIDDEN_EXTENSIONS = ['.db', '.db-wal', '.db-shm', '.sqlite', '.sqlite3', '.sqlite-wal', '.sqlite-shm', '.docx', '.doc', '.pdf'];

/**
 * What the packaged server actually reads at runtime:
 *
 *   server.js + package.json  the entry point
 *   .next/**                  the compiled server and static chunks
 *   node_modules/**           the traced dependencies (see COMPLETE_PACKAGES)
 *   drizzle/**                migrations, applied on first run
 *
 * Note: `public/**` and `.next/static/**` are copied by their own dedicated
 * `extraResources` entries below; excluding them from EXTRA_RESOURCES_FILTER
 * prevents electron-builder from concurrently writing the same files twice on
 * Windows (which causes EBUSY on large font files like NotoSansSC-Bold.otf).
 *
 * Everything else in the tracing output is the rest of the repository. A deny
 * list got this wrong twice: `data/`, then `.git/` (598 MB of history) with the
 * whole source tree beside it — the 0.1.3 build came out at 416 MB because the
 * tracer had copied the checkout, not the app. A list of what to keep cannot
 * silently grow a new directory the way a list of what to drop can.
 */
const EXTRA_RESOURCES_INCLUDE = [
  'server.js',
  'package.json',
  'node_modules/**/*',
  '.next/**/*',
  'drizzle/**/*',
];

/**
 * The FileSet filter is a glob array, not a callback, so the allow list stays a
 * list. It is matched against the same relative paths electron-builder uses.
 */
const EXTRA_RESOURCES_FILTER = [
  // The dot directory needs its own patterns: electron-builder matches entries
  // without `dot: true`, so `.next/**/*` alone leaves the directory out.
  ...EXTRA_RESOURCES_INCLUDE.flatMap((pattern) =>
    pattern.startsWith('.') ? [pattern.split('/')[0], pattern] : [pattern],
  ),
  '!public/**/*',
  '!.next/static/**/*',
  ...FORBIDDEN_DIRS.map((dir) => `!${dir}/**/*`),
  ...FORBIDDEN_EXTENSIONS.map((ext) => `!**/*${ext}`),
];

/**
 * Copy the standalone server's node_modules into the packaged Resources tree.
 *
 * extraResources refuses to carry node_modules — electron-builder assumes it owns
 * dependency packing — and does so silently: the first build produced a
 * standalone tree with zero of its 83 traced packages, packaged cleanly, and only
 * failed when the app tried to load better-sqlite3 at runtime. Copying here in
 * afterPack sidesteps that filter entirely.
 */
function copyStandaloneNodeModules(resourcesDir, projectDir) {
  const from = join(projectDir, '.next', 'standalone', 'node_modules');
  const to = join(resourcesDir, 'standalone', 'node_modules');
  if (!existsSync(from)) {
    throw new Error(`Missing traced standalone node_modules at ${from} — run \`next build\` first`);
  }
  // macOS: pnpm's default isolated layout is relative symlinks into .pnpm, which
  // keep resolving once the whole tree is copied, so copy them verbatim.
  //
  // Windows: pnpm links packages with ABSOLUTE junctions into the build machine's
  // .pnpm store (`node_modules/next -> C:\...\node_modules\.pnpm\next@...`). There
  // is nothing portable to preserve — a verbatim copy would ship links that only
  // resolve on the machine that built them and dangle everywhere else. Dereference
  // instead, so the packaged app carries real files. CI avoids the question with
  // node-linker=hoisted; a local `dist:win` cannot, because the Next standalone
  // output re-creates the project's links next to its own trimmed `.pnpm`.
  //
  // (Separately: `cpSync` with `verbatimSymlinks: true` aborts the process on some
  // Node 22 builds — see docs/career/进度与执行计划.md. Dereferencing sidesteps it.)
  const copyOptions =
    process.platform === 'win32'
      ? { recursive: true, dereference: true }
      : { recursive: true, verbatimSymlinks: true };
  cpSync(from, to, copyOptions);
  completeTracedPackages(to, projectDir);
}

/**
 * Packages whose CommonJS entry the file tracer leaves behind.
 *
 * `next build` traces the packages named in `serverExternalPackages` by following
 * ESM imports, so a dual-format package ends up copied with only its `lib/esm`
 * tree. Nothing notices at build time: the packaged server starts, pages render,
 * and only the first `require()` walks `main` into the absent `lib/cjs`. That is
 * how PDF export failed in the packaged app with
 * `Cannot find module '<...>/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js'`,
 * then `@puppeteer/browsers` one launch later. Copying these packages from the
 * repository's own install restores both formats.
 *
 * Keep this list tight — `next` alone would add 127 MB — and re-run
 * `node data/m1/complete-externals.mjs` against a fresh package if a new
 * runtime dependency starts failing this way.
 */
/**
 * Packages Next traces only partially and the app cannot start without.
 *
 * `puppeteer-core` / `@puppeteer/browsers` are dual-format: Next traces the ESM
 * entry only, while the packaged server `require()`s the CJS one, so the whole
 * package is copied instead of the traced subset.
 *
 * `semver` is the same failure one level down: `@puppeteer/browsers/lib/esm/
 * browser-data/chrome.js` imports it, Next traced only `classes/`, `functions/`
 * and `internal/`, and `semver/package.json` points at the missing `index.js`.
 * The 2026-11-26 independent review hit exactly that: every request touching the
 * career service — plain text import included — answered 500 with
 * "Cannot find package …/node_modules/semver/index.js", so the shipped app could
 * not import a single résumé. A file list cannot catch this class of bug: the
 * directory and package.json were both present and correct.
 *
 * Adding a name here is a last resort — prefer fixing the trace. Never add
 * `next` (127 MB) or anything the app does not import at runtime.
 */
const COMPLETE_PACKAGES = ['puppeteer-core', '@puppeteer/browsers', 'semver'];

function completeTracedPackages(nodeModulesDir, projectDir) {
  for (const name of COMPLETE_PACKAGES) {
    const source = join(projectDir, 'node_modules', name);
    const target = join(nodeModulesDir, name);
    if (!existsSync(source)) {
      throw new Error(`Missing ${name} in ${join(projectDir, 'node_modules')} — run \`pnpm install\` first`);
    }
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true, dereference: true });
  }
}

// electron-builder hands afterPack an `Arch` enum member, not a string.
const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };

/** prebuildify names its binaries `<platform>-<arch>.node`. */
function prebuildTriple(electronPlatformName, arch) {
  const archName = ARCH_NAMES[arch];
  if (archName === undefined) throw new Error(`Unknown electron-builder arch: ${arch}`);
  return `${electronPlatformName}-${archName}`;
}

/**
 * Locate better-sqlite3's prebuilt binary under either node_modules layout.
 *
 * CI installs with `node-linker=hoisted` so the tree copied into the app has no
 * symlinks to survive (Windows junctions are absolute and would bake in the
 * build machine's paths); a local `pnpm dist:mac` keeps pnpm's default isolated
 * layout. Both have to pass, and neither may hardcode a version.
 */
function findSqlitePrebuild(nodeModulesDir, triple) {
  const hoisted = join(nodeModulesDir, 'better-sqlite3', 'prebuilds', `${triple}.node`);
  if (existsSync(hoisted)) return hoisted;

  const pnpmDir = join(nodeModulesDir, '.pnpm');
  if (!existsSync(pnpmDir)) return null;
  const packageDir = readdirSync(pnpmDir).find((name) => name.startsWith('better-sqlite3@'));
  if (packageDir === undefined) return null;

  const isolated = join(
    pnpmDir,
    packageDir,
    'node_modules',
    'better-sqlite3',
    'prebuilds',
    `${triple}.node`,
  );
  return existsSync(isolated) ? isolated : null;
}

/**
 * Fail the build for the "packages fine, cannot start" class of defect.
 *
 * Every entry here is a path the main process resolves at runtime, so a silent
 * copy failure would otherwise only surface as a broken app on a user's machine.
 */
function verifyPackagedLayout(resourcesDir, electronPlatformName, arch) {
  const required = [
    'standalone/server.js',
    'standalone/.next/static',
    'standalone/public',
    'standalone/node_modules',
    'drizzle/migrations',
    'splash.html',
    'startup-error.html',
    // `node -r <missing>` aborts before the entry script, so omitting this would
    // stop the server from ever starting. Catch it at build time instead.
    'next-title-guard.js',
  ];
  const missing = required.filter((entry) => !existsSync(join(resourcesDir, entry)));
  if (missing.length > 0) {
    throw new Error(`Packaged app is missing required resources: ${missing.join(', ')}`);
  }

  const migrations = readdirSync(join(resourcesDir, 'drizzle', 'migrations')).filter((name) =>
    name.endsWith('.sql'),
  );
  if (migrations.length === 0) {
    throw new Error('Packaged app has no migration SQL — the app would start with no tables');
  }

  // better-sqlite3 ships prebuildify N-API binaries; without the one matching
  // the target platform AND arch the database cannot open at all. Checking the
  // target rather than the host is what makes a cross-arch mistake loud: an
  // arm64 binary in an x64 dmg builds cleanly and crashes on first launch.
  const triple = prebuildTriple(electronPlatformName, arch);
  const prebuild = findSqlitePrebuild(join(resourcesDir, 'standalone', 'node_modules'), triple);
  if (prebuild === null) {
    throw new Error(`Missing better-sqlite3 prebuild for ${triple} in the packaged app`);
  }
}

/**
 * Ad-hoc sign the .app, and fail the build if the result does not validate.
 *
 * `identity: null` tells electron-builder not to sign, and without this step
 * nothing else does either: the bundle ships carrying only the linker-generated
 * signature that comes on the raw Electron binary. That signature says
 * `Identifier=Electron` and `Sealed Resources=none` — it covers the executable
 * Electron shipped, not the application built around it. `codesign --verify`
 * rejects it with "code has no resources but signature indicates they must be
 * present".
 *
 * It runs anyway when launched straight out of a build directory, because
 * Gatekeeper only assesses a bundle carrying `com.apple.quarantine` — which is
 * exactly what a browser download attaches. So the failure appears only after
 * downloading a release: macOS reports "JadeAI 已损坏，无法打开" and offers
 * nothing but Move to Trash. An unsigned build is not merely unverified, it is
 * unopenable.
 *
 * An ad-hoc signature is anonymous, so Gatekeeper still refuses the first
 * launch — but with the "unidentified developer" prompt, which right-click →
 * Open clears. Shipping a real Developer ID signature plus notarization is what
 * removes the prompt entirely; that needs credentials this repo does not have.
 *
 * Must run after copyStandaloneNodeModules: signing seals the bundle's
 * contents, so anything added afterwards invalidates it again.
 */
function adhocSignMacApp(appPath) {
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  // Verify here rather than trusting the exit code above: this is the check
  // that would have caught the broken signature before it reached a release.
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
}

/**
 * Fail the build if the packaged resources carry anything personal.
 *
 * Runs on the RESULT rather than on the intent, so it holds even when the copy
 * path changes. The check is deliberately about path shape, not file contents:
 * a `data/career-exports/*.docx` is wrong no matter what it contains, and a
 * filename scan stays cheap on a 800 MB tree.
 */
function assertNoPrivatePayload(resourcesDir) {
  const hits = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = relative(resourcesDir, full).split(sep).join('/');
      if (entry.isDirectory()) {
        if (FORBIDDEN_DIRS.includes(entry.name)) {
          hits.push(`${rel}/ (directory)`);
          continue;
        }
        walk(full);
        continue;
      }
      const lower = entry.name.toLowerCase();
      if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        hits.push(`${rel} (${statSync(full).size} bytes)`);
      }
    }
  };
  walk(resourcesDir);

  const asarPath = join(resourcesDir, 'app.asar');
  if (existsSync(asarPath)) {
    try {
      const asarCli = join(__dirname, '..', 'node_modules', '@electron', 'asar', 'bin', 'asar.js');
      const listing = execFileSync(process.execPath, [asarCli, 'list', asarPath], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      for (const raw of listing.split(/\r?\n/)) {
        const rel = raw.replace(/^\/+/, '').trim();
        if (!rel) continue;
        const parts = rel.split('/');
        const inNm = parts.includes('node_modules');
        const lower = rel.toLowerCase();
        if (!inNm && parts.some((p) => FORBIDDEN_DIRS.includes(p))) {
          hits.push(`app.asar:${rel} (forbidden dir)`);
        } else if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
          hits.push(`app.asar:${rel} (forbidden extension)`);
        }
      }
    } catch (error) {
      hits.push(`app.asar (unreadable: ${error?.message ?? error})`);
    }
  }

  if (hits.length > 0) {
    throw new Error(
      `Packaged app carries ${hits.length} private/build artefact(s) — a personal ` +
        `resume or database would ship to users. Fix the source of the copy, do not ` +
        `just delete the file:\n  ${hits.slice(0, 20).join('\n  ')}` +
        (hits.length > 20 ? `\n  …and ${hits.length - 20} more` : ''),
    );
  }
}

/**
 * Import what the server imports, with the packaged runtime, before we ship.
 *
 * The 2026-11-26 review found the installer could be built, signed, installed and
 * launched while `await import('puppeteer-core')` inside it failed: the packaged
 * Next server pulls puppeteer through the career service, so a missing transitive
 * dependency turned every such request into a 500. Presence checks passed; only
 * actually importing caught it. So this runs the packaged executable as Node
 * (`ELECTRON_RUN_AS_NODE`) with the packaged `node_modules` and fails the build if
 * any entry the server needs is unresolvable.
 */
const RUNTIME_PROBES = ["await import('puppeteer-core')", "await import('@puppeteer/browsers')", "await import('semver')", "await import('better-sqlite3')"];

function assertRuntimeModules(resourcesDir, context) {
  const standaloneDir = join(resourcesDir, 'standalone');
  const productName = context.packager.appInfo.productFilename;
  const exeName = context.electronPlatformName === 'darwin' ? productName : `${productName}.exe`;
  const useNode = process.env.CAREER_PROBE_WITH_NODE === '1';
  const exe = useNode
    ? process.execPath
    : context.electronPlatformName === 'darwin'
      ? join(context.appOutDir, `${productName}.app`, 'Contents', 'MacOS', productName)
      : join(context.appOutDir, exeName);
  const script = `${RUNTIME_PROBES.join('; ')}\nconsole.log('runtime probes ok')`;
  try {
    execFileSync(exe, ['--input-type=module', '-e', script], {
      cwd: standaloneDir,
      env: useNode ? process.env : { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (error) {
    const detail = [error?.stderr, error?.stdout, error?.message].filter(Boolean).join('\n').trim();
    throw new Error(
      `Packaged runtime cannot import its own dependencies (${useNode ? 'Node' : `${exeName} as Node`}):\n${detail}\n` +
        'A file list cannot prove this — fix the traced copy (see COMPLETE_PACKAGES) and rebuild.',
    );
  }
  console.log(
    useNode
      ? `  • runtime imports verified via Node (${RUNTIME_PROBES.length} entry points, CAREER_PROBE_WITH_NODE=1 — verify packaged executable on host before release)`
      : `  • runtime imports verified (${RUNTIME_PROBES.length} entry points)`,
  );
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  afterPack: async (context) => {
    const isMac = context.electronPlatformName === 'darwin';
    const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    const resourcesDir = isMac
      ? join(appPath, 'Contents', 'Resources')
      : join(context.appOutDir, 'resources');

    copyStandaloneNodeModules(resourcesDir, context.packager.projectDir);
    verifyPackagedLayout(resourcesDir, context.electronPlatformName, context.arch);
    assertNoPrivatePayload(resourcesDir);
    assertRuntimeModules(resourcesDir, context);
    console.log(`  • packaged layout verified (${prebuildTriple(context.electronPlatformName, context.arch)})`);

    // Last, so the signature seals everything copied above.
    if (isMac) {
      adhocSignMacApp(appPath);
      console.log('  • ad-hoc signature applied and verified');
    }
  },

  appId: 'com.careerworkbench.desktop',
  productName: 'CareerWorkbench',
  directories: {
    buildResources: 'resources/build',
    output: 'release',
  },

  // Only the compiled main/preload bundles belong in the asar. Everything the
  // Next child process reads goes through extraResources instead: it runs as a
  // separate process and cannot read from inside an asar archive.
  files: [
    'out/main/**',
    'out/preload/**',
    'package.json',
    '!**/*.map',
    '!src{,/**/*}',
    '!electron{,/**/*}',
    '!scripts{,/**/*}',
    '!docs{,/**/*}',
    '!config{,/**/*}',
    '!drizzle{,/**/*}',
    '!test{,/**/*}',
    '!images{,/**/*}',
    '!data{,/**/*}',
    '!jadeai-data{,/**/*}',
    '!.next{,/**/*}',
    '!release{,/**/*}',
    '!{README.md,README.zh-CN.md,ARCHITECTURE.md,FEATURE-IDEAS.md,Dockerfile,docker_run_local.sh}',
    '!{blog-zh.md,blog-zh-2.md}',
    '!{.env,.env.*,.npmrc,pnpm-lock.yaml,pnpm-workspace.yaml}',
    '!{tsconfig.json,tsconfig.tsbuildinfo,eslint.config.mjs,vitest.config.ts,postcss.config.mjs}',
    '!{drizzle.config.ts,next.config.ts,components.json,next-env.d.ts}',
  ],

  extraResources: [
    // The Next standalone server, forked by the main process in production.
    // node_modules is copied separately in afterPack — extraResources drops it.
    //
    // Filtered rather than copied wholesale: the standalone tree mirrors the
    // project root, so a `data/` directory holding the author's own export
    // drafts (or a nested `release/`) would otherwise be sealed into the
    // installer. assertNoPrivatePayload() re-checks the result.
    { from: '.next/standalone', to: 'standalone', filter: EXTRA_RESOURCES_FILTER },
    // Next requires these two beside the standalone server; it does not copy
    // them itself (documented Next behaviour, not an oversight here).
    { from: '.next/static', to: 'standalone/.next/static' },
    { from: 'public', to: 'standalone/public' },
    // Drizzle migrations, handed to the child as JADE_MIGRATIONS_DIR. Phase 1
    // made a missing migrations dir throw loudly, so getting this path wrong
    // fails the app at startup instead of silently leaving an empty database.
    { from: 'drizzle/migrations', to: 'drizzle/migrations' },
    // Splash and error pages are resolved at the resource ROOT, without a
    // `resources/` prefix — resolveResourceFile() joins straight onto
    // process.resourcesPath.
    { from: 'resources/splash.html', to: 'splash.html' },
    { from: 'resources/startup-error.html', to: 'startup-error.html' },
    // Preloaded into the Next child via `node -r`; see the file for why.
    { from: 'resources/next-title-guard.js', to: 'next-title-guard.js' },
    { from: 'resources/build/icon.png', to: 'build/icon.png' },
  ],

  // better-sqlite3 13 ships prebuildify N-API binaries for 8 platform triples,
  // so there is nothing to compile. Leaving this on would try to rebuild it
  // against Electron's V8 headers, which fails outright for this package.
  npmRebuild: false,

  // No arch here on purpose: it comes from the CLI (`--mac --arm64`, `--mac
  // --x64`), because each arch must be built on a runner of that arch. Native
  // modules cannot be cross-packaged — an arm64 better-sqlite3 in an x64 dmg
  // builds cleanly and crashes on first launch, which afterPack now catches.
  mac: {
    icon: 'resources/build/icon.icns',
    category: 'public.app-category.productivity',
    target: ['dmg'],
    // null means electron-builder does not sign; afterPack ad-hoc signs instead.
    // Leaving it at that alone shipped an unopenable app — see adhocSignMacApp.
    identity: null,
    hardenedRuntime: false,
    gatekeeperAssess: false,
  },

  dmg: {
    artifactName: 'CareerWorkbench-${version}-mac-${arch}.${ext}',
  },

  win: {
    // Generated from the 1024px png; there is no separate .ico to keep in sync.
    icon: 'resources/build/icon.png',
    target: ['nsis'],
  },

  nsis: {
    // One installation, replaced in place. The 2026-11-26 acceptance build was
    // installed per-machine into C:\Program Files\CareerWorkbench; a per-user
    // default would land in %LOCALAPPDATA%\Programs and leave that older copy
    // running side by side (two shortcuts, two versions, whichever the user
    // clicks). Electron-builder uninstalls the previous version from the SAME
    // scope before copying files, and, in the per-machine branch, also removes a
    // leftover per-user install — so pinning the scope to per-machine makes
    // "install the new setup" mean "this app is now this version, once".
    //
    // The cost is a UAC prompt: the installer is unsigned, so the prompt is
    // expected and is the price of writing into Program Files.
    oneClick: true,
    perMachine: true,
    runAfterFinish: true,
    // User data (the master résumé and drafts) lives in %APPDATA% and must
    // survive both upgrades and uninstalls.
    deleteAppDataOnUninstall: false,
    shortcutName: '岗位简历工作台',
    artifactName: 'CareerWorkbench-${version}-win-${arch}-setup.${ext}',
  },
};
