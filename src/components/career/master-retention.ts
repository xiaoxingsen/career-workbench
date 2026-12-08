'use client';

import type { Fact } from '@/lib/career/types';
import type { ReferenceMaterialView } from '@/lib/career/materials-types';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';

export const RetainMaster = createContext<(() => () => void) | null>(null);

/** An open optimizer owns its preview, selections and pending request until the user closes it. */
export function useRetainMaster() {
  const retain = useContext(RetainMaster);
  useEffect(() => retain?.(), [retain]);
}

export interface MasterOptimizerSources {
  revision: number;
  facts: Fact[];
  materials: ReferenceMaterialView[];
  ready: boolean;
  refresh: () => Promise<void>;
}

export const OptimizerSources = createContext<MasterOptimizerSources | null>(null);

function useMasterSources() {
  const sources = useContext(OptimizerSources);
  if (!sources) throw new Error('母简历优化器缺少来源数据');
  return sources;
}

export function useOptimizerInputs(defaultIds: string[] = [], excludeText = '') {
  const sources = useMasterSources();
  const { facts, materials, revision } = sources;
  const [override, setOverride] = useState<{ added: string[]; removed: string[] }>({ added: [], removed: [] });
  const byId = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);
  const materialIds = Array.from(new Set([...defaultIds.filter((id) => !override.removed.includes(id)), ...override.added]))
    .filter((id) => byId.has(id) && byId.get(id)?.status !== 'archived');
  const setMaterialIds = (ids: string[]) => setOverride({
    added: ids.filter((id) => !defaultIds.includes(id)),
    removed: defaultIds.filter((id) => !ids.includes(id)),
  });
  const availableFacts = useMemo(() => facts.filter((f) =>
    f.kind === 'bullet' && (f.confirmed || f.provisional) && !f.archived && f.text.trim() !== excludeText.trim(),
  ), [facts, excludeText]);

  // Capture the inputs from the render that launched the request, even if it resolves on another tab.
  function signature(used: Array<{ id: string }> = []) {
    const ids = Array.from(new Set([...defaultIds, ...materialIds, ...used.map((m) => m.id)])).sort();
    return JSON.stringify([revision, defaultIds, materialIds, ids.map((id) => {
      const m = byId.get(id);
      return m ? [id, m.positioning, m.status, m.title, m.summary, m.learningNotes, m.contentSnippet,
        m.relPath, m.category, m.sourceGroup, m.domains, m.linkedGroups, m.linkedFactIds] : [id];
    })]);
  }
  return { ...sources, availableFacts, materialIds, setMaterialIds, signature };
}
