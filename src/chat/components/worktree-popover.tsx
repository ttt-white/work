import type { ComponentProps } from 'react';
import { ActionPopover } from './action-popover';

export function WorktreePopover(props: ComponentProps<typeof ActionPopover>) {
  return <ActionPopover data-worktree-popover="" {...props} />;
}
