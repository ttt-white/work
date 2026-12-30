import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Sheet } from './ui';

type Options = { title?: string; confirmLabel?: string; destructive?: boolean };
type Request = Options & { owner: symbol; description: string; opener: HTMLElement | null; resolve: (value: boolean) => void };
type Confirm = {
  ask: (owner: symbol, description: string, options?: Options) => Promise<boolean>;
  cancel: (owner: symbol) => void;
};
const Context = createContext<Confirm | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request>();
  const current = useRef<Request | undefined>(undefined);
  const pointer = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const remember = (event: PointerEvent) => {
      pointer.current =
        event.target instanceof Element ? event.target.closest<HTMLElement>('button, a[href], [role=button]') : null;
    };
    const keyboard = () => {
      pointer.current = null;
    };
    document.addEventListener('pointerdown', remember, true);
    document.addEventListener('keydown', keyboard, true);
    return () => {
      document.removeEventListener('pointerdown', remember, true);
      document.removeEventListener('keydown', keyboard, true);
    };
  }, []);
  const finish = useCallback((accepted: boolean) => {
    const pending = current.current;
    current.current = undefined;
    setRequest(undefined);
    pending?.resolve(accepted);
  }, []);
  const [value] = useState<Confirm>(() => ({
    ask: (owner, description, options) => {
      current.current?.resolve(false);
      return new Promise((resolve) => {
        const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const opener = pointer.current?.isConnected ? pointer.current : focused;
        current.current = { ...options, owner, description, opener, resolve };
        setRequest(current.current);
      });
    },
    cancel: (owner) => {
      if (current.current?.owner === owner) finish(false);
    },
  }));
  useLayoutEffect(() => () => current.current?.resolve(false), []);
  return (
    <Context value={value}>
      {children}
      {request && (
        <Sheet
          title={request.title ?? '确认操作'}
          close={() => finish(false)}
          role="alertdialog"
          descriptionId="mobile-confirm-description"
          restoreFocus={request.opener}
        >
          <p id="mobile-confirm-description" className="hint mb-5">
            {request.description}
          </p>
          <div className="flex gap-3">
            <button type="button" data-initial-focus className="action secondary flex-1" onClick={() => finish(false)}>
              取消
            </button>
            <button
              type="button"
              className={'action flex-1' + (request.destructive ? ' bg-bad text-surface' : '')}
              onClick={() => finish(true)}
            >
              {request.confirmLabel ?? '继续'}
            </button>
          </div>
        </Sheet>
      )}
    </Context>
  );
}

// Dismiss on unmount or a change of project/task/connection, so an old approval
// cannot resume against a different scope after the user answers.
export function useConfirm(scope?: unknown) {
  const context = useContext(Context);
  if (!context) throw new Error('移动确认需要 ConfirmProvider');
  const [owner] = useState(() => Symbol('mobile-confirm'));
  useLayoutEffect(() => () => context.cancel(owner), [context, owner, scope]);
  return useCallback((description: string, options?: Options) => context.ask(owner, description, options), [context, owner]);
}
