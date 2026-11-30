import { Header } from '@/components/layout/header';
import { CareerTabs } from '@/components/career/career-tabs';
import { UnsavedGuard } from '@/components/career/unsaved-guard';
import { SettingsDialog } from '@/components/settings/settings-dialog';

/** The five everyday entrances of the career workbench share one header. */
export default function CareerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-background">
      <Header />
      <main className="mx-auto max-w-[1600px] px-4 py-6">
        <CareerTabs />
        <UnsavedGuard />
        {children}
      </main>
      {/* Header opens the settings dialog through shared state, so every layout
          that mounts it must mount the dialog too — without this the gear icon did
          nothing on the career pages and the dialog only appeared after navigating
          to a page that does mount it (found 2026-11-26). */}
      <SettingsDialog />
    </div>
  );
}
