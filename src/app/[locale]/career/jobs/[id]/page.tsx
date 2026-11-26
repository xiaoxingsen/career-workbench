'use client';

import { DraftPage } from '@/components/career/draft-page';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DraftPage draftId={id} />;
}
