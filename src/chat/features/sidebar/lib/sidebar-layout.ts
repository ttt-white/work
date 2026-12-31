export type RightSidebarTab = 'ai-vault' | 'changes' | 'search';
export type LeftSidebarView = 'workspaces' | 'files';
export type SidebarLayout = {
  leftSidebarView: LeftSidebarView;
  rightSidebarTab: RightSidebarTab;
};

export function readSidebarLayout(record: Record<string, unknown> = {}): SidebarLayout {
  // Move a saved right-hand file tree to the left and restore the tool it displaced.
  const movedFiles = record['rightSidebarTab'] === 'files';
  const tab = movedFiles ? record['previousRightTab'] : record['rightSidebarTab'];
  return {
    leftSidebarView: !movedFiles && record['leftSidebarView'] === 'workspaces' ? 'workspaces' : 'files',
    rightSidebarTab: tab === 'changes' || tab === 'search' ? tab : 'ai-vault',
  };
}

export const LEFT_MIN = 200;
export const LEFT_MAX = 420;
export const RIGHT_MIN = 220;
export const RIGHT_MAX = 2000;
const WORKBENCH_MIN = 320;

export type SidebarViewport = { width: number; rail: number; activity: number };
type SidebarPreferences = {
  sidebarOpen: boolean;
  sidebarWidth: number;
  rightSidebarOpen: boolean;
  rightSidebarWidth: number;
};

// Only constrain displayed sizes. A temporary squeeze must not become the next saved layout.
export function fitSidebars(saved: SidebarPreferences, { width, rail, activity }: SidebarViewport, priority: 'left' | 'right') {
  const drawer = width <= 760;
  const available = width - rail - WORKBENCH_MIN;
  const exclusive = drawer || available < LEFT_MIN + RIGHT_MIN + activity;
  const sidebarOpen = saved.sidebarOpen && (!exclusive || !saved.rightSidebarOpen || priority === 'left');
  const rightSidebarOpen = saved.rightSidebarOpen && (!exclusive || !saved.sidebarOpen || priority === 'right');
  const sidebarMaxWidth = drawer
    ? LEFT_MAX
    : Math.min(LEFT_MAX, Math.max(LEFT_MIN, available - (rightSidebarOpen ? RIGHT_MIN + activity : 6)));
  const sidebarWidth = Math.min(saved.sidebarWidth, sidebarMaxWidth);
  const rightSidebarMaxWidth = Math.min(
    RIGHT_MAX,
    Math.max(RIGHT_MIN, (drawer ? width - 40 : available - (sidebarOpen ? sidebarWidth : 0)) - activity),
  );
  return {
    sidebarOpen,
    sidebarWidth,
    sidebarMaxWidth,
    rightSidebarOpen,
    rightSidebarWidth: Math.min(saved.rightSidebarWidth, rightSidebarMaxWidth),
    rightSidebarMaxWidth,
  };
}
