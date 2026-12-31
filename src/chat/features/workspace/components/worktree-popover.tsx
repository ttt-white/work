import type { ComponentProps } from 'react';
import { ActionPopover } from '../../../shared/components/action-popover';

export function WorktreePopover(props: ComponentProps<typeof ActionPopover>) {
  return <ActionPopover data-worktree-popover="" {...props} />;
}
