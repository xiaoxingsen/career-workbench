'use client';

import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export interface UnconfirmedItem {
  factId: string;
  section: string;
  group: string;
  text: string;
  status: 'provisional' | 'unconfirmed';
  note: string;
}

interface ProvisionalModalProps {
  open: boolean;
  items: UnconfirmedItem[];
  busy?: boolean;
  onClose: () => void;
  onRemoveItem: (factId: string) => Promise<void>;
  onConfirmAllAndFinalize: () => Promise<void>;
}

export function ProvisionalModal({
  open,
  items,
  busy,
  onClose,
  onRemoveItem,
  onConfirmAllAndFinalize,
}: ProvisionalModalProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700 dark:text-red-300">
            <AlertTriangle className="h-5 w-5" />
            发现 {items.length} 条未核准或暂用内容
          </DialogTitle>
        </DialogHeader>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          以下内容在母简历里还处于「暂用」或「待核实」状态。你可以逐条从本稿移出，或确认无误后二次点击放行定稿。
        </p>
        <div className="max-h-72 space-y-2 overflow-y-auto py-1">
          {items.map((item) => (
            <div
              key={item.factId}
              className="flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50/70 p-2.5 text-xs dark:border-red-900/60 dark:bg-red-950/30"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    {item.status === 'provisional' ? '暂用待核' : '未确认'}
                  </span>
                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                    {item.section} · {item.group}
                  </span>
                </div>
                <p className="text-zinc-900 dark:text-zinc-100">{item.text}</p>
                <p className="text-zinc-500">{item.note}</p>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void onRemoveItem(item.factId)}
              >
                移出本稿
              </Button>
            </div>
          ))}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            返回修改
          </Button>
          <Button variant="destructive" onClick={() => void onConfirmAllAndFinalize()} disabled={busy}>
            {busy ? '定稿中…' : '我已核对，确认放行并定稿'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
