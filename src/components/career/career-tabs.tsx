'use client';

import { usePathname } from '@/i18n/routing';
import { Link } from '@/i18n/routing';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/career/master', label: '母简历', match: '/career/master' },
  { href: '/career/materials', label: '方向与素材', match: '/career/materials' },
  { href: '/career/discover', label: '岗位发现', match: '/career/discover' },
  { href: '/career/new', label: '新建岗位', match: '/career/new' },
  { href: '/career/jobs', label: '岗位版本', match: '/career/jobs' },
  { href: '/career/applications', label: '投递台账', match: '/career/applications' },
  { href: '/career/growth', label: '技能成长', match: '/career/growth' },
];

export function CareerTabs() {
  const pathname = usePathname();
  const active = TABS.find((tab) => pathname.startsWith(tab.match)) ?? TABS[0];
  return (
    <nav className="mb-6 flex items-center gap-1 border-b border-zinc-200 dark:border-zinc-800">
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          className={cn(
            '-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors',
            active.href === tab.href
              ? 'border-brand text-zinc-900 dark:text-zinc-100'
              : 'border-transparent text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
