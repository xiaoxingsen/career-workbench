'use client';

import { useEffect, useState } from 'react';
import { Link } from '@/i18n/routing';
import { HolisticStudio } from './holistic-studio';

const ALLOWED_RETURN_PREFIXES = ['/career/discover', '/career/applications', '/career/jobs'];

function resolveSafeReturnTarget(): { href: string; label: string } {
  if (typeof window === 'undefined') {
    return { href: '/career/jobs', label: '← 返回 C · 定制列表' };
  }
  const sp = new URLSearchParams(window.location.search);
  const from = sp.get('from');
  const rawReturnTo = sp.get('returnTo');
  if (
    rawReturnTo &&
    rawReturnTo.startsWith('/') &&
    !rawReturnTo.startsWith('//') &&
    ALLOWED_RETURN_PREFIXES.some((prefix) => rawReturnTo.startsWith(prefix))
  ) {
    if (from === 'discover' || rawReturnTo.startsWith('/career/discover')) {
      return { href: rawReturnTo, label: '← 返回 B · 意向采岗' };
    }
    return { href: rawReturnTo, label: '← 返回 C · 定制列表' };
  }
  if (from === 'discover') {
    return { href: '/career/discover', label: '← 返回 B · 意向采岗' };
  }
  return { href: '/career/jobs', label: '← 返回 C · 定制列表' };
}

export function DraftPage({ draftId }: { draftId: string }) {
  const [backTarget, setBackTarget] = useState<{ href: string; label: string }>({
    href: '/career/jobs',
    label: '← 返回 C · 定制列表',
  });

  useEffect(() => {
    setBackTarget(resolveSafeReturnTarget());
  }, []);

  return (
    <div className="space-y-4">
      <Link
        href={backTarget.href}
        className="inline-flex items-center text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        {backTarget.label}
      </Link>
      <HolisticStudio draftId={draftId} />
    </div>
  );
}
