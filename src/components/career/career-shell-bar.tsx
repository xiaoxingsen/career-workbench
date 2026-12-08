'use client';

import { useCallback, useEffect, useState } from 'react';
import { ClipboardList, HardDriveDownload } from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';
import { request } from '@/lib/career/client';
import type { CareerProfileView, MatchLensView } from '@/lib/career/matching/types';
import { cn } from '@/lib/utils';
import { ApplicationsDrawer } from './applications-drawer';
import { BackupRestoreDialog } from './backup-restore-dialog';
import { CareerProfileDrawer } from './career-profile-drawer';
import { emitSummaryRefresh } from './use-dirty-guard';

interface NavStageItem {
  step: string;
  href: string;
  label: string;
  match: RegExp;
  badgeKey?: 'conflicts';
}

const PRIMARY_NAV: NavStageItem[] = [
  {
    step: 'A',
    href: '/career/master',
    label: '个人资料库',
    match: /^\/career\/(master|materials)/,
    badgeKey: 'conflicts',
  },
  {
    step: 'B',
    href: '/career/discover',
    label: '意向采岗',
    match: /^\/career\/discover/,
  },
  {
    step: 'C',
    href: '/career/jobs',
    label: 'AI 简历定制',
    match: /^\/career\/(jobs|new|drafts)/,
  },
];

interface MasterSummaryResponse {
  facts?: Array<{ confirmed: boolean; provisional?: boolean; hidden?: boolean }>;
}

interface AppsSummaryResponse {
  items?: Array<{ status: string }>;
}

export function CareerShellBar() {
  const pathname = usePathname();
  const [profile, setProfile] = useState<CareerProfileView | null>(null);
  const [lenses, setLenses] = useState<MatchLensView[]>([]);
  const [conflictCount, setConflictCount] = useState(0);
  const [activeAppCount, setActiveAppCount] = useState(0);

  const [profileOpen, setProfileOpen] = useState(false);
  const [profileTab, setProfileTab] = useState<'profile' | 'lenses'>('profile');
  const [appsOpen, setAppsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);

  const loadSummary = useCallback(async () => {
    const [masterRes, appsRes, profileRes, lensesRes] = await Promise.all([
      request<MasterSummaryResponse | null>('/api/career/master').catch(() => null),
      request<AppsSummaryResponse | null>('/api/career/applications').catch(() => null),
      request<CareerProfileView | null>('/api/career/profile').catch(() => null),
      request<{ lenses: MatchLensView[] } | null>('/api/career/lenses').catch(() => null),
    ]);
    if (masterRes?.facts) {
      const pending = masterRes.facts.filter(
        (f) => !f.hidden && (!f.confirmed || f.provisional),
      ).length;
      setConflictCount(pending);
    } else {
      setConflictCount(0);
    }
    if (appsRes?.items) {
      setActiveAppCount(appsRes.items.filter((it) => it.status !== 'closed').length);
    }
    if (profileRes) setProfile(profileRes);
    if (lensesRes?.lenses) setLenses(lensesRes.lenses);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadSummary();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadSummary, pathname]);

  useEffect(() => {
    const handleRefresh = () => {
      void loadSummary();
    };
    const handleOpenProfile = (event: Event) => {
      const custom = event as CustomEvent<{ tab?: 'profile' | 'lenses' }>;
      setProfileTab(custom.detail?.tab ?? 'profile');
      setProfileOpen(true);
    };
    window.addEventListener('cw:summary-refresh', handleRefresh);
    window.addEventListener('cw:open-profile', handleOpenProfile);
    return () => {
      window.removeEventListener('cw:summary-refresh', handleRefresh);
      window.removeEventListener('cw:open-profile', handleOpenProfile);
    };
  }, [loadSummary]);

  const defaultLens = lenses.find((l) => l.isDefault) ?? lenses[0];

  return (
    <>
      <div className="sticky top-0 z-30 -mx-4 mb-5 border-b border-border bg-background/95 px-4 py-2.5 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2.5">
          <nav aria-label="求职工作台三大核心流程" className="flex flex-wrap items-center gap-1.5 overflow-x-auto pb-0.5">
            {PRIMARY_NAV.map((item, idx) => {
              const active = item.match.test(pathname);
              const badge = item.badgeKey === 'conflicts' ? conflictCount : 0;
              return (
                <div key={item.href} className="flex items-center gap-1.5">
                  {idx > 0 && (
                    <span className="hidden text-xs text-muted-foreground/60 sm:inline">→</span>
                  )}
                  <Link
                    href={item.href}
                    className={cn(
                      'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
                      active
                        ? 'bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900'
                        : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-flex h-5 w-5 items-center justify-center rounded text-[11px] font-bold',
                        active
                          ? 'bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900'
                          : 'bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
                      )}
                    >
                      {item.step}
                    </span>
                    <span>{item.label}</span>
                    {badge > 0 && (
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                          active
                            ? 'bg-white/20 text-white dark:bg-zinc-900/20 dark:text-zinc-900'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
                        )}
                      >
                        {badge}
                      </span>
                    )}
                  </Link>
                </div>
              );
            })}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAppsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-accent"
              title="打开轻量投递与面试记录抽屉"
            >
              <ClipboardList className="h-3.5 w-3.5 text-brand" />
              <span>投递记录</span>
              {activeAppCount > 0 && (
                <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-sky-800 dark:bg-sky-950 dark:text-sky-300">
                  {activeAppCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setBackupOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              title="工作台全量备份与恢复"
            >
              <HardDriveDownload className="h-3.5 w-3.5" />
              <span>全量备份</span>
            </button>
          </div>
        </div>
      </div>

      <ApplicationsDrawer
        open={appsOpen}
        onClose={() => {
          setAppsOpen(false);
          void loadSummary();
        }}
      />

      <CareerProfileDrawer
        open={profileOpen}
        initialTab={profileTab}
        onClose={() => setProfileOpen(false)}
        profile={profile}
        lenses={lenses}
        activeLensId={defaultLens?.id}
        onRefresh={async () => {
          await loadSummary();
        }}
        onSaved={() => {
          emitSummaryRefresh();
        }}
      />

      <BackupRestoreDialog
        open={backupOpen}
        onClose={() => setBackupOpen(false)}
        onRestored={() => {
          emitSummaryRefresh();
        }}
      />
    </>
  );
}
