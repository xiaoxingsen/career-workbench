import { Header } from '@/components/layout/header';
import { CareerTabs } from '@/components/career/career-tabs';

/** The three everyday entrances of the career workbench share one header. */
export default function CareerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-background">
      <Header />
      <main className="mx-auto max-w-6xl px-4 py-6">
        <CareerTabs />
        {children}
      </main>
    </div>
  );
}
