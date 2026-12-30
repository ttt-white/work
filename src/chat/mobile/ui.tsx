import { ChevronLeft, CircleAlert, KeyboardOff, LoaderCircle, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useSwipeBack } from './swipe';

export function HideKeyboard() {
  return (
    <button
      className="icon dismiss-keyboard text-sub"
      aria-label="收起键盘"
      type="button"
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}
    >
      <KeyboardOff size={19} />
    </button>
  );
}

export function Header({ title, back, children }: { title: string; back?: () => void; children?: ReactNode }) {
  return (
    <header className="top">
      {back && (
        <button className="icon -ml-2" aria-label="返回" onClick={back}>
          <ChevronLeft />
        </button>
      )}
      <h1 className="title">{title}</h1>
      {children}
    </header>
  );
}
export function State({ icon: Icon, title, children }: { icon?: LucideIcon | string; title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-36 flex-1 flex-col items-center justify-center gap-2 px-5 py-6 text-center">
      {typeof Icon === 'string' ? (
        <img src={Icon} className="mb-2 size-14" alt="" />
      ) : Icon ? (
        <Icon size={32} strokeWidth={1.65} className="text-muted mb-1" />
      ) : (
        <LoaderCircle className="text-muted motion-safe:animate-spin" />
      )}
      <h2 className="text-[18px] font-semibold tracking-tight">{title}</h2>
      {children && <div className="hint max-w-xs">{children}</div>}
    </div>
  );
}
export function Notice({ text, clear }: { text: string; clear?: () => void }) {
  return text ? (
    <div
      role="alert"
      className="bg-bad/10 text-bad mx-4 my-2 flex max-h-36 shrink-0 items-start gap-2 overflow-auto rounded-xl py-3 pr-2 pl-3 text-sm break-words"
    >
      <CircleAlert size={17} className="mt-0.5" />
      <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
      {clear && (
        <button aria-label="关闭提示" className="-my-2 p-2" onClick={clear}>
          <X size={17} />
        </button>
      )}
    </div>
  ) : null;
}
export function Sheet({
  title,
  close,
  children,
  back,
  role,
  descriptionId,
  restoreFocus,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  back?: () => void;
  role?: 'dialog' | 'alertdialog';
  descriptionId?: string;
  restoreFocus?: HTMLElement | null;
}) {
  const swipe = useSwipeBack(back ?? close);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
    };
  }, [restoreFocus]);
  return (
    <dialog
      {...swipe}
      aria-label={title}
      aria-describedby={descriptionId}
      role={role}
      ref={ref}
      className="bg-surface text-ink mx-auto mt-auto w-full max-w-lg rounded-t-3xl backdrop:bg-black/45 sm:mb-auto sm:rounded-3xl"
      style={{ maxHeight: 'calc(var(--view-height, 100dvh) - 1rem)' }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="title">{title}</h2>
          <button className="icon bg-panel -mr-2" aria-label="关闭" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
