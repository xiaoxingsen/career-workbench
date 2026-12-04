'use client';

import { useEffect, useState } from 'react';
import { Link } from '@/i18n/routing';
import { DraftEditor } from './draft-editor';

const ALLOWED_RETURN_PREFIXES = ['/career/discover', '/career/applications', '/career/jobs'];

function resolveSafeReturnTarget(): { href: string; label: string } {
  if (typeof window === 'undefined') {
    return { href: '/career/jobs', label: '← 返回岗位版本' };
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
      return { href: rawReturnTo, label: '← 返回岗位发现（继续筛岗）' };
    }
    if (rawReturnTo.startsWith('/career/applications')) {
      return { href: rawReturnTo, label: '← 返回投递台账' };
    }
    return { href: rawReturnTo, label: '← 返回岗位版本' };
  }
  if (from === 'discover') {
    return { href: '/career/discover', label: '← 返回岗位发现（继续筛岗）' };
  }
  return { href: '/career/jobs', label: '← 返回岗位版本' };
}

export function DraftPage({ draftId }: { draftId: string }) {
  const [backTarget, setBackTarget] = useState<{ href: string; label: string }>({
    href: '/career/jobs',
    label: '← 返回岗位版本',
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
      <DraftEditor draftId={draftId} />
    </div>
  );
}
