import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
const pkgVersion = (() => {
  try {
    return (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version?: string }).version || '0.2.0';
  } catch {
    return '0.2.0';
  }
})();

const nextConfig: NextConfig = {
  output: 'standalone',
  env: {
    NEXT_PUBLIC_APP_VERSION: pkgVersion,
  },
  serverExternalPackages: ['better-sqlite3', 'puppeteer-core', '@sparticuz/chromium-min'],

  /**
   * Keep local state out of the standalone output.
   *
   * `output: 'standalone'` mirrors anything the build traced back into
   * `.next/standalone`, and this repo runs the app from its own root: `data/`
   * holds the local SQLite database and the Word/PDF drafts it exports, and the
   * release output directories hold previous packaging runs. All of them were
   * being traced, which is how the 714b19e installer ended up shipping the
   * author's real resumes — and how each build nested the previous installer
   * inside the next one. Excluding them here fixes it at the source; the
   * packaging config filters and re-checks as a second layer (see
   * config/electron-builder.config.cjs).
   *
   * NOTE (measured 2026-11-26): Next 16.1.6 + Turbopack ignores this option —
   * a build with it still traced `data` (30 files), `release` (72) and
   * `release-next` (228) into `.next/standalone`. It is kept because it is the
   * documented mechanism and should start working again once tracing honours
   * it; the packaging filter is what actually holds the line today.
   */
  outputFileTracingExcludes: {
    // Keys are route globs and values are project-relative globs — `'*'` and a
    // bare `data/**` match nothing here, which is why the first attempt at this
    // left the files in place.
    '/*': [
      './data/**',
      './release/**',
      './release-next/**',
      './交付/**',
      './.playwright-cli/**',
      './docs/**',
      './test/**',
    ],
    '*': [
      './data/**',
      './release/**',
      './release-next/**',
      './交付/**',
      './.playwright-cli/**',
      './docs/**',
      './test/**',
    ],
  },
};

export default withNextIntl(nextConfig);
