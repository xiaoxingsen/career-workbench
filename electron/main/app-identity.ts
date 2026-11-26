// Identity of this fork. It must stay distinct from the upstream JadeAI desktop
// app at every point the OS or the user could confuse the two:
//
//  - productName decides the executable name, the Start Menu shortcut and — via
//    app.getName() in main/index.ts — the userData directory on every platform.
//  - appId decides the Windows AppUserModelID / macOS bundle identifier.
//  - RELEASE_REPOSITORY is deliberately null: the upstream feed would offer an
//    official JadeAI installer as an "update" to this app, which would replace
//    it and point it back at the upstream data directory.
//
// Keep in sync with config/electron-builder.config.cjs and
// scripts/build-electron.mjs (both are plain JS and cannot import this file).

/** ASCII product name: becomes the executable name and the userData folder. */
export const APP_PRODUCT_NAME = 'CareerWorkbench';

/** Human-readable name shown in the window title and shortcut. */
export const APP_DISPLAY_NAME = '岗位简历工作台';

/** Bundle identifier, distinct from upstream's com.jadeai.desktop. */
export const APP_ID = 'com.careerworkbench.desktop';

/** Upstream project this fork is built from. Reference only, never queried. */
export const UPSTREAM_REPOSITORY = 'LingyiChen-AI/JadeAI';

/** Where update releases come from. null disables the update check entirely. */
export const RELEASE_REPOSITORY: string | null = null;
