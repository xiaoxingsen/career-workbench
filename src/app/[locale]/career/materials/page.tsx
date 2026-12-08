'use client';

import { useEffect } from 'react';
import { useRouter } from '@/i18n/routing';

export default function CareerMaterialsRoute() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/career/master?zone=materials');
  }, [router]);
  return <p className="py-10 text-center text-sm text-zinc-500">正在打开 A · 个人资料库…</p>;
}
