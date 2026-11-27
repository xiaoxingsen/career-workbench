#!/usr/bin/env node
/**
 * Nothing personal outside the folder that says it is personal.
 *
 * The fifth round found real résumé files living beside the evidence, and the
 * delivered archive is meant to be forwarded. This walks a delivery directory,
 * reports every Word/PDF/database file that sits outside a folder whose name
 * contains 仅本机, and compares it with the personal files it knows about.
 *
 *   node scripts/career/acceptance/delivery-privacy-scan.mjs \
 *     --root 交付/工单01-06_第四轮返工 --ref 交付/工单01-06_第四轮返工/02_母稿与投递件_仅本机
 *
 * Exit 0 = nothing outside the personal folder, 1 = something is, 2 = cannot scan.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const root = arg('--root', '交付/工单01-06_第四轮返工');
const ref = arg('--ref', join(root, '02_母稿与投递件_仅本机'));
if (!existsSync(root)) {
  console.error(`✗ no delivery directory at ${root}`);
  process.exit(2);
}

const PERSONAL = /\.(docx|pdf|db|db-wal|db-shm)$/i;
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const personal = new Map();
const walkRef = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkRef(path);
    else if (PERSONAL.test(entry.name)) personal.set(sha(path), relative(root, path));
  }
};
if (existsSync(ref)) walkRef(ref);

const hits = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.includes('仅本机')) continue;
      walk(path);
      continue;
    }
    if (!PERSONAL.test(entry.name)) continue;
    const size = statSync(path).size;
    const digest = sha(path);
    hits.push({
      path: relative(root, path),
      bytes: size,
      sha256: digest,
      alsoIn: personal.get(digest) ?? null,
    });
  }
};
walk(root);

console.log(`scanned ${root}`);
console.log(`personal folder: ${existsSync(ref) ? ref : '(missing)'} — ${personal.size} files`);
if (hits.length === 0) {
  console.log('✓ no Word/PDF/database file outside the personal folder');
  process.exit(0);
}
console.log(`✗ ${hits.length} file(s) outside the personal folder:`);
for (const hit of hits) {
  console.log(`  ${hit.path} — ${hit.bytes} bytes${hit.alsoIn ? ` (same bytes as ${hit.alsoIn})` : ''}`);
}
process.exit(1);
