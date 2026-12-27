import {
  Activity,
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
} from 'react';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { createPortal } from 'react-dom';
import { useShellFields } from '@/chat/store';
import { retryableLazy } from './retryable-lazy';

const LinkedFolderList = retryableLazy('关联文件夹', async () => ({
  default: (await import('./linked-folder-list')).LinkedFolderList,
}));
const ExplorerPanel = retryableLazy('文件列表', async () => ({
  default: (await import('./right-sidebar-explorer')).ExplorerPanel,
}));
const Dock = createContext<RefCallback<HTMLDivElement> | null>(null);

export function ExplorerSlot({ side }: { side: 'left' | 'right' }) {
  const attach = useContext(Dock);
  return <div data-explorer-side={side} ref={attach} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" />;
}

function ExplorerContents() {
  const {
    shell: { explorerRoute: route },
    actions,
  } = useShellFields('explorerRoute');
  const exit = () => {
    actions.showExplorer();
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-orca-explorer-shell] [role=tree]')?.focus({ preventScroll: true }),
    );
  };
  return (
    <>
      <Activity mode={route?.kind === 'linked' ? 'hidden' : 'visible'}>
        <ExplorerPanel loadingFallback={<PanelLoading label="文件列表" />} route={route?.kind === 'workspace' ? route : null} />
      </Activity>
      {route?.kind === 'linked' && (
        <LinkedFolderList
          loadingFallback={<PanelLoading label="关联文件夹" />}
          key={JSON.stringify(route)}
          route={route}
          onExit={exit}
        />
      )}
    </>
  );
}

// Changing a portal's container would remount the tree. Only move the container itself.
// With no slot, Activity suspends directory watches, shortcuts and popups until it returns.
export function ExplorerDock({ children }: { children: ReactNode }) {
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.className = 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden';
    return element;
  });
  const [slot, setSlot] = useState<HTMLDivElement | null>();
  const offsets = useRef<[HTMLElement, number][]>([]);
  const attach = useCallback(
    (target: HTMLDivElement | null) => {
      if (!target) return;
      target.appendChild(host);
      setSlot(target);
      return () => {
        if (host.parentNode !== target) return;
        // WebViews reset scrollTop when a node is detached. Save both the tree and
        // its overlaid search results before removal, even for a direct side swap.
        offsets.current = Array.from(host.querySelectorAll<HTMLElement>('[data-explorer-scroll]'), (node) => [
          node,
          node.scrollTop,
        ]);
        host.remove();
        setSlot(null);
      };
    },
    [host],
  );
  useLayoutEffect(() => {
    if (!slot) return;
    for (const [node, top] of offsets.current) {
      if (top && node.isConnected) node.scrollTo({ top, behavior: 'instant' });
    }
    offsets.current = [];
  }, [slot]);
  return (
    <Dock value={attach}>
      {children}
      {slot !== undefined &&
        createPortal(
          <Activity mode={slot ? 'visible' : 'hidden'}>
            <ExplorerContents />
          </Activity>,
          host,
        )}
    </Dock>
  );
}
