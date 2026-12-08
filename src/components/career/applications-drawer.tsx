'use client';

import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ApplicationsPage } from './applications-page';

interface ApplicationsDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function ApplicationsDrawer({ open, onClose }: ApplicationsDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side="right" className="w-full max-w-4xl overflow-y-auto p-5 sm:max-w-4xl">
        <SheetHeader className="mb-3 border-b border-border pb-3">
          <SheetTitle className="text-base">投递与面试记录</SheetTitle>
        </SheetHeader>
        {open && <ApplicationsPage />}
      </SheetContent>
    </Sheet>
  );
}
