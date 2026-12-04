'use client';

import { usePathname } from '@/i18n/routing';
import { Link } from '@/i18n/routing';
import { cn } from '@/lib/utils';

/**
 * v0.11.0：7 页签收敛为 6 页签。「新建岗位」不再是一级入口——`/career/new` 路由仍可访问，
 * 由「岗位版本」页右上角「+ 手动新建岗位」进入，因此访问 /career/new 时高亮「岗位版本」。
 */
const TABS = [
  { href: '/career/master', label: '母简历', match: ['/career/master'] },
  { href: '/career/materials', label: '方向与素材', match: ['/career/materials'] },
  { href: '/career/discover', label: '岗位发现', match: ['/career/discover'] },
  { href: '/career/jobs', label: '岗位版本', match: ['/career/jobs', '/career/new', '/career/drafts'] },
  { href: '/career/applications', label: '投递台账', match: ['/career/applications'] },
  { href: '/career/growth', label: '技能成长', match: ['/career/growth'] },
];

export function CareerTabs() {
  const pathname = usePathname();
  const active = TABS.find((tab) => tab.match.some((prefix) => pathname.startsWith(prefix))) ?? TABS[0];
  return (
    <nav className="mb-6 flex items-center gap-1 overflow-x-auto border-b border-border">
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          className={cn(
            '-mb-px shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors',
            active.href === tab.href
              ? 'border-brand text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
