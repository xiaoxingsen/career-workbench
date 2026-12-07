'use client';

import { useCallback, useEffect, useState } from 'react';
import { HardDriveDownload, UserCheck2 } from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';
import { request } from '@/lib/career/client';
import type { DeliveryQueueResponse } from '@/lib/career/delivery-types';
import type { CareerProfileView, MatchLensView } from '@/lib/career/matching/types';
import { cn } from '@/lib/utils';
import { BackupRestoreDialog } from './backup-restore-dialog';
import { CareerProfileDrawer } from './career-profile-drawer';
import { emitSummaryRefresh } from './use-dirty-guard';

interface NavStageGroup {
  stage: string;
  items: Array<{
    href: string;
    label: string;
    match: RegExp;
    badgeKey?: 'conflicts' | 'queue';
  }>;
}

const STAGE_GROUPS: NavStageGroup[] = [
  {
    stage: '底稿',
    items: [
      { href: '/career/master', label: '简历底稿', match: /^\/career\/master/, badgeKey: 'conflicts' },
      { href: '/career/materials', label: '项目素材库', match: /^\/career\/materials/ },
    ],
  },
  {
    stage: '定制',
    items: [
      { href: '/career/discover', label: '搜岗筛选', match: /^\/career\/discover/, badgeKey: 'queue' },
      { href: '/career/jobs', label: '定制简历', match: /^\/career\/(jobs|new|drafts)/ },
    ],
  },
  {
    stage: '复盘',
    items: [
      { href: '/career/applications', label: '投递与面试', match: /^\/career\/applications/ },
      { href: '/career/growth', label: '短板补学', match: /^\/career\/growth/ },
    ],
  },
];

interface MasterSummaryResponse {
  facts?: Array<{ confirmed: boolean; provisional?: boolean; hidden?: boolean }>;
}

export function CareerShellBar() {
  const pathname = usePathname();
  const [profile, setProfile] = useState<CareerProfileView | null>(null);
  const [lenses, setLenses] = useState<MatchLensView[]>([]);
  const [conflictCount, setConflictCount] = useState(0);
  const [queueCount, setQueueCount] = useState(0);

  const [profileOpen, setProfileOpen] = useState(false);
  const [profileTab, setProfileTab] = useState<'profile' | 'lenses'>('profile');
  const [backupOpen, setBackupOpen] = useState(false);

  const loadSummary = useCallback(async () => {
    const [masterRes, queueRes, profileRes, lensesRes] = await Promise.all([
      request<MasterSummaryResponse | null>('/api/career/master').catch(() => null),
      request<DeliveryQueueResponse | null>('/api/career/delivery').catch(() => null),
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
    if (queueRes?.summary) {
      const s = queueRes.summary;
      setQueueCount((s.queued ?? 0) + (s.dryRunOk ?? 0) + (s.awaitingConfirm ?? 0) + (s.pausedOrFailed ?? 0));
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

  const primaryDir = profile?.snapshot.activeDirections.find(
    (d) => d.key === profile.stored.primaryDirectionKey,
  );
  const defaultLens = lenses.find((l) => l.isDefault) ?? lenses[0];

  return (
    <>
      <div className="sticky top-0 z-30 -mx-4 mb-5 border-b border-border bg-background/95 px-4 py-2.5 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2.5">
          <nav
            aria-label="求职工作台"
            className="flex flex-wrap items-center gap-2 overflow-x-auto pb-0.5"
          >
            {STAGE_GROUPS.map((group, groupIdx) => (
              <div
                key={group.stage}
                className={cn(
                  'flex items-center gap-1',
                  groupIdx > 0 && 'border-l border-border/80 pl-2',
                )}
              >
                <span className="hidden px-1 text-[10px] font-medium text-muted-foreground sm:inline">
                  {group.stage}
                </span>
                {group.items.map((item) => {
                  const active = item.match.test(pathname);
                  const badge =
                    item.badgeKey === 'conflicts'
                      ? conflictCount
                      : item.badgeKey === 'queue'
                        ? queueCount
                        : 0;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
                        active
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                          : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                      )}
                    >
                      <span>{item.label}</span>
                      {badge > 0 && (
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                            active
                              ? 'bg-white/20 text-white dark:bg-zinc-900/20 dark:text-zinc-900'
                              : item.badgeKey === 'conflicts'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                                : 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
                          )}
                        >
                          {badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setProfileTab('profile');
                setProfileOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-accent"
              title="配置全局职业画像与多维度评分视角"
            >
              <UserCheck2 className="h-3.5 w-3.5 text-brand" />
              <span className="max-w-[140px] truncate">
                {primaryDir ? primaryDir.name : '设定职业画像'}
              </span>
              {defaultLens && (
                <span className="hidden rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground md:inline">
                  {defaultLens.name}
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
