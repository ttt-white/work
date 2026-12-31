import { Button } from '@/chat/ui/button';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from 'lucide-react';

export type ContextMenuActionItem = {
  kind?: 'item' | undefined;
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string | undefined;
  description?: string | undefined;
  disabled?: boolean | undefined;
  destructive?: boolean | undefined;
  onSelect: () => void;
};
export type ContextMenuSubmenuItem = {
  kind: 'submenu';
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean | undefined;
  items: ContextMenuItem[];
};
export type ContextMenuItem = ContextMenuActionItem | ContextMenuSubmenuItem | { kind: 'separator'; id: string };
export type ContextMenuState = { width?: number; x: number; y: number; items: ContextMenuItem[]; label?: string | undefined };

export function clampMenuPosition(x: number, y: number, width: number, height: number) {
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const maxTop = Math.max(8, window.innerHeight - height - 8);
  return { left: Math.min(Math.max(8, x), maxLeft), top: Math.min(Math.max(8, y), maxTop) };
}

export function copyTextToClipboard(text: string): void {
  if (!text || typeof navigator === 'undefined' || !navigator.clipboard) return;
  void navigator.clipboard.writeText(text).catch(() => {});
}

function renderMenuItems(
  items: ContextMenuItem[],
  onClose: () => void,
  openSubmenu: (id: string, element: HTMLButtonElement, disabled: boolean) => void,
  openSubmenuId: string | null,
  closeSubmenu: () => void,
) {
  return items.map((item) => {
    if (item.kind === 'separator') return <div key={item.id} className="tab-context-separator" role="separator" />;
    if (item.kind === 'submenu') {
      return (
        <Button
          variant="plain"
          key={item.id}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={openSubmenuId === item.id}
          className="tab-context-item"
          disabled={item.disabled}
          data-context-submenu={item.id}
          onMouseEnter={(event) => openSubmenu(item.id, event.currentTarget, Boolean(item.disabled))}
          onClick={(event) => openSubmenu(item.id, event.currentTarget, Boolean(item.disabled))}
        >
          {item.icon}
          <span className="tab-context-item-body">
            <span className="tab-context-item-label">{item.label}</span>
          </span>
          <ChevronRight className="size-3.5 opacity-70" />
        </Button>
      );
    }
    return (
      <Button
        variant="plain"
        key={item.id}
        type="button"
        role="menuitem"
        aria-label={item.description ? item.label : undefined}
        aria-description={item.description && item.shortcut ? `${item.description} · ${item.shortcut}` : item.description}
        className="tab-context-item"
        data-destructive={item.destructive ? '' : undefined}
        disabled={item.disabled}
        onPointerEnter={closeSubmenu}
        onFocus={closeSubmenu}
        onClick={() => {
          onClose();
          item.onSelect();
        }}
      >
        {item.icon}
        <span className="tab-context-item-body">
          <span className="tab-context-item-label">{item.label}</span>
          {item.description ? <span className="tab-context-item-description">{item.description}</span> : null}
        </span>
        {item.shortcut ? <span className="tab-context-shortcut">{item.shortcut}</span> : null}
      </Button>
    );
  });
}

export function ContextMenu({ menu, onClose }: { menu: ContextMenuState; onClose: () => void }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [submenuPosition, setSubmenuPosition] = useState({ left: menu.x, top: menu.y });
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setPosition(clampMenuPosition(menu.x, menu.y, rect.width, rect.height));
  }, [menu.x, menu.y, menu.items]);

  useEffect(() => {
    if (!restoreFocusRef.current && document.activeElement instanceof HTMLElement) {
      restoreFocusRef.current = document.activeElement;
    }
    const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [menu]);

  useEffect(
    () => () => {
      const focused = document.activeElement;
      const restore = restoreFocusRef.current;
      if (
        restore?.isConnected &&
        (!focused || focused === document.body || menuRef.current?.contains(focused) || submenuRef.current?.contains(focused))
      ) {
        restore.focus({ preventScroll: true });
      }
    },
    [],
  );

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) || submenuRef.current?.contains(event.target)))
        return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (submenuRef.current?.contains(document.activeElement)) {
          setOpenSubmenuId(null);
          menuRef.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus({ preventScroll: true });
          return;
        }
        onClose();
      }
    };
    const onDismiss = () => onClose();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [onClose]);

  const openSubmenu = (id: string, element: HTMLButtonElement, disabled: boolean) => {
    if (disabled) return;
    const rect = element.getBoundingClientRect();
    const width = Math.min(260, window.innerWidth - 16);
    const item = menu.items.find((row) => row.kind === 'submenu' && row.id === id);
    const height = item?.kind === 'submenu' ? Math.min(window.innerHeight - 16, item.items.length * 34 + 14) : 0;
    const left = rect.right + width + 8 > window.innerWidth ? rect.left - width - 4 : rect.right + 4;
    setSubmenuPosition(clampMenuPosition(left, rect.top, width, height));
    setOpenSubmenuId(id);
  };

  const submenu = menu.items.find((item): item is ContextMenuSubmenuItem => item.kind === 'submenu' && item.id === openSubmenuId);
  return createPortal(
    <>
      <div
        ref={menuRef}
        className="tab-context-menu"
        role="menu"
        aria-label={menu.label ?? '上下文菜单'}
        style={{ width: menu.width, left: `${position.left}px`, top: `${position.top}px` }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Tab') {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key === 'ArrowRight') {
            const target = event.target;
            if (target instanceof HTMLButtonElement && target.dataset['contextSubmenu']) {
              event.preventDefault();
              const item = menu.items.find((row) => row.kind === 'submenu' && row.id === target.dataset['contextSubmenu']);
              if (item?.kind === 'submenu') {
                openSubmenu(item.id, target, Boolean(item.disabled));
                requestAnimationFrame(() =>
                  submenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }),
                );
              }
            }
            return;
          }
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            buttons[(index + 1) % buttons.length]?.focus();
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
          } else if (event.key === 'Home') {
            event.preventDefault();
            buttons[0]?.focus();
          } else if (event.key === 'End') {
            event.preventDefault();
            buttons[buttons.length - 1]?.focus();
          } else if (event.key === 'Enter' || event.key === ' ') {
            const active = document.activeElement;
            if (active instanceof HTMLButtonElement && event.currentTarget.contains(active)) {
              event.preventDefault();
              event.stopPropagation();
              active.click();
              if (active.dataset['contextSubmenu']) {
                requestAnimationFrame(() =>
                  submenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }),
                );
              }
            }
          }
        }}
      >
        {renderMenuItems(menu.items, onClose, openSubmenu, openSubmenuId, () => setOpenSubmenuId(null))}
      </div>
      {submenu ? (
        <div
          ref={submenuRef}
          className="tab-context-menu"
          role="menu"
          aria-label={submenu.label}
          data-context-submenu-panel={submenu.id}
          style={{ left: `${submenuPosition.left}px`, top: `${submenuPosition.top}px` }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Tab') {
              event.preventDefault();
              onClose();
              return;
            }
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              event.stopPropagation();
              setOpenSubmenuId(null);
              menuRef.current?.querySelector<HTMLButtonElement>(`[data-context-submenu="${submenu.id}"]`)?.focus();
            }
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              buttons[(index + 1) % buttons.length]?.focus();
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
            } else if (event.key === 'Home') {
              event.preventDefault();
              buttons[0]?.focus();
            } else if (event.key === 'End') {
              event.preventDefault();
              buttons[buttons.length - 1]?.focus();
            } else if ((event.key === 'Enter' || event.key === ' ') && document.activeElement instanceof HTMLButtonElement) {
              event.preventDefault();
              document.activeElement.click();
            }
          }}
        >
          {renderMenuItems(submenu.items, onClose, openSubmenu, null, () => {})}
        </div>
      ) : null}
    </>,
    document.body,
  );
}
