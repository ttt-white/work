import type { ActionPopoverAnchor } from '../../../shared/lib/action-popover';

export type WorktreeCreationAnchor = ActionPopoverAnchor;

export function worktreeCreationAnchor(trigger?: HTMLElement): WorktreeCreationAnchor {
  const focused = document.activeElement?.closest<HTMLElement>('button, [role="menuitem"], [role="option"]');
  const target = trigger ?? focused ?? document.querySelector<HTMLElement>('[aria-label="新建工作区"]');
  return { trigger: target, rect: target?.getBoundingClientRect() ?? new DOMRect(16, 72, 0, 0) };
}
