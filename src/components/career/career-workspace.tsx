'use client';

import { memo, useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from '@/i18n/routing';
import { request } from '@/lib/career/client';
import type { NavigationSummary } from '@/lib/career/navigation';
import { RetainMaster } from './master-retention';
import { CareerTabs } from './career-tabs';
import { UnsavedGuard } from './unsaved-guard';
import { MasterSkeleton } from './workbench-skeletons';

const Vault = memo(dynamic(() => import('./vault-page').then((m) => m.VaultPage), { loading: MasterSkeleton }));
const Studio = memo(dynamic(() => import('./draft-page').then((m) => m.DraftPage)));
export function CareerWorkspace({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const onMaster = pathname === '/career/master';
  const currentDraft = pathname.match(/^\/career\/jobs\/([^/]+)$/)?.[1];
  const [workingDrafts, setWorkingDrafts] = useState<string[]>([]);
  const retainDraft = useCallback((id: string, keep: boolean) => {
    setWorkingDrafts((ids) => {
      if (ids.includes(id) === keep) return ids;
      return keep ? [...ids, id] : ids.filter((old) => old !== id);
    });
  }, []);
  const drafts = currentDraft && !workingDrafts.includes(currentDraft) ? [...workingDrafts, currentDraft] : workingDrafts;
  const [openOptimizers, setOpenOptimizers] = useState(0);
  const [summary, setSummary] = useState<NavigationSummary | null>(null);
  const retain = useCallback(() => {
    setOpenOptimizers((count) => count + 1);
    return () => setOpenOptimizers((count) => count - 1);
  }, []);

  useEffect(() => {
    let controller: AbortController | undefined;
    function refresh() {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void request<NavigationSummary>('/api/career/navigation', { signal: current.signal })
        .then((next) => { if (!current.signal.aborted) setSummary(next); })
        .catch(() => {});
    }
    refresh();
    window.addEventListener('cw:summary-refresh', refresh);
    return () => {
      controller?.abort();
      window.removeEventListener('cw:summary-refresh', refresh);
    };
  }, [pathname]);

  return (
    <RetainMaster.Provider value={retain}>
      <CareerTabs summary={summary} />
      <UnsavedGuard />
      {(onMaster || openOptimizers > 0) && (
        <div hidden={!onMaster} inert={!onMaster}>
          <Vault active={onMaster} keepEditor={openOptimizers > 0} masterFactCount={summary?.activeFacts ?? 0}
            profileConfigured={summary?.profileConfigured ?? false} hasCareerJobs={summary?.hasJobs ?? false} />
        </div>
      )}
      {drafts.map((id) => (
        <div key={id} hidden={id !== currentDraft} inert={id !== currentDraft}>
          <Studio draftId={id} active={id === currentDraft} onRetain={retainDraft} />
        </div>
      ))}
      {children}
    </RetainMaster.Provider>
  );
}
