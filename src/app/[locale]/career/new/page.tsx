'use client';

import { Suspense } from 'react';
import { NewJobPage } from '@/components/career/new-job-page';

export default function Page() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-zinc-500">正在加载岗位表单…</div>}>
      <NewJobPage />
    </Suspense>
  );
}
