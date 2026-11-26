'use client';

import { useEffect } from 'react';
import { useRouter } from '@/i18n/routing';

export default function CareerPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/career/master');
  }, [router]);
  return <p className="py-10 text-center text-sm text-zinc-500">正在打开母简历…</p>;
}
