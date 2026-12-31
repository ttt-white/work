import { useState, type ReactNode } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import { LoaderCircle } from 'lucide-react';
import { Button } from '@/chat/ui/button';

export type SystemConfirmationRequest = {
  title: string;
  description: string;
  confirm: string;
  details?: ReactNode;
  run: () => Promise<void>;
};

export function SystemConfirmation({ request, close }: { request: SystemConfirmationRequest; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await request.run();
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content
          data-system-confirmation=""
          className="work-dialog fixed top-1/2 left-1/2 z-[101] flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-1/2 flex-col gap-4 overflow-auto p-4"
        >
          <Dialog.Title className="text-sm font-semibold wrap-anywhere">{request.title}</Dialog.Title>
          <Dialog.Description className="text-muted-foreground text-xs leading-5 wrap-anywhere">
            {request.description}
          </Dialog.Description>
          {request.details}
          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button size="sm" variant="outline" disabled={busy}>
                取消
              </Button>
            </Dialog.Close>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void confirm()}>
              {busy ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {request.confirm}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
