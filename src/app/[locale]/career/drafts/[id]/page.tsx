import { redirect } from 'next/navigation';

export default async function DraftRedirectPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  redirect(`/${locale}/career/jobs/${id}`);
}
