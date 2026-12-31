import { useState } from 'react';
import { retryableLazy } from '../../../shared/components/retryable-lazy';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';
import { filterSummary, type SidebarView } from '@/chat/features/sidebar/lib/sidebar-sections';
import type { BoardProject } from '@/chat/features/workspace/lib/workspace-board';

const loadOptions = () => import('./sidebar-options-content');
const OptionsContent = retryableLazy('工作区选项', loadOptions, {
  wrapError: (alert) => (
    <DropdownMenuContent side="right" align="start">
      {alert}
    </DropdownMenuContent>
  ),
});
const preloadOptions = () => void loadOptions().catch(() => {});

export type SidebarOptionsProps = {
  view: SidebarView;
  change: (patch: Partial<SidebarView>) => void;
  projects: BoardProject[];
  hasGroups: boolean;
};

export function SidebarOptions(props: SidebarOptionsProps) {
  const [visited, setVisited] = useState(false);
  const { count, clearProjects } = filterSummary(props.view, props.projects);
  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (open) setVisited(true);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="plain"
          onPointerEnter={preloadOptions}
          onFocus={preloadOptions}
          type="button"
          className="app-sidebar-icon-btn"
          data-sidebar-header-reveal={count ? undefined : ''}
          tooltip aria-label={count ? '工作区选项（' + count + ' 个筛选条件已启用）' : '工作区选项'}
        >
          <SlidersHorizontal className="size-3.5" strokeWidth={2.25} />
        </Button>
      </DropdownMenuTrigger>
      {visited && <OptionsContent {...props} clearProjects={clearProjects} />}
    </DropdownMenu>
  );
}
