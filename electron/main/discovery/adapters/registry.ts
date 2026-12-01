import type { LiveDiscoveryAdapter } from '../types';
import { bossAdapter } from './boss';
import { createGenericAdapter } from './generic';
import { liepinAdapter } from './liepin';

const BUILTIN_ADAPTERS: Record<string, LiveDiscoveryAdapter> = {
  boss: bossAdapter,
  liepin: liepinAdapter,
};

export function resolveAdapter(
  platformId: string,
  options?: { name?: string; baseUrl?: string },
): LiveDiscoveryAdapter {
  const key = platformId.trim().toLowerCase();
  return BUILTIN_ADAPTERS[key] ?? createGenericAdapter(key, options);
}

export function listBuiltinAdapterIds(): string[] {
  return Object.keys(BUILTIN_ADAPTERS);
}
