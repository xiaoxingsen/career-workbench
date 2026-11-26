'use client';

import { Link } from '@/i18n/routing';
import { DraftEditor } from './draft-editor';

export function DraftPage({ draftId }: { draftId: string }) {
  return (
    <div className="space-y-4">
      <Link href="/career/jobs" className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">
        ← 返回岗位版本
      </Link>
      <DraftEditor draftId={draftId} />
    </div>
  );
}
