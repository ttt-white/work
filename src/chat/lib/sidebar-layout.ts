export type RightTool = 'ai-vault' | 'changes' | 'search';
export type RightSidebarTab = 'files' | RightTool;
export type LeftSidebarView = 'workspaces' | 'files';
export type SidebarLayout = {
  leftSidebarView: LeftSidebarView;
  explorerSide: 'left' | 'right';
  rightSidebarTab: RightSidebarTab;
  previousRightTab: RightTool;
};

function tool(value: unknown): RightTool {
  return value === 'changes' || value === 'search' ? value : 'ai-vault';
}

// A saved right-hand explorer predates left-hand files. Do not show a second copy on upgrade.
export function readSidebarLayout(record: Record<string, unknown> = {}): SidebarLayout {
  const rightSidebarTab = record['rightSidebarTab'] === 'files' ? 'files' : tool(record['rightSidebarTab']);
  const leftSidebarView = rightSidebarTab === 'files' || record['leftSidebarView'] === 'workspaces' ? 'workspaces' : 'files';
  const explorerSide =
    rightSidebarTab === 'files' || (leftSidebarView === 'workspaces' && record['explorerSide'] === 'right') ? 'right' : 'left';
  return {
    leftSidebarView,
    explorerSide,
    rightSidebarTab,
    previousRightTab: rightSidebarTab === 'files' ? tool(record['previousRightTab']) : rightSidebarTab,
  };
}

export function selectRightTool(current: SidebarLayout, tab: RightSidebarTab): SidebarLayout {
  // Only return layout fields. The caller can be the whole shell model.
  const { leftSidebarView, explorerSide, rightSidebarTab, previousRightTab } = current;
  if (tab === 'files') {
    return {
      leftSidebarView: 'workspaces',
      explorerSide: 'right',
      rightSidebarTab: tab,
      previousRightTab: rightSidebarTab === 'files' ? previousRightTab : rightSidebarTab,
    };
  }
  return { leftSidebarView, explorerSide, rightSidebarTab: tab, previousRightTab: tab };
}

export function selectLeftView(current: SidebarLayout, view: LeftSidebarView): SidebarLayout {
  const { explorerSide, rightSidebarTab, previousRightTab } = current;
  return {
    leftSidebarView: view,
    explorerSide: view === 'files' ? 'left' : explorerSide,
    rightSidebarTab: view === 'files' && rightSidebarTab === 'files' ? previousRightTab : rightSidebarTab,
    previousRightTab,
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
export function fitSidebars(
  saved: SidebarPreferences,
  { width, rail, activity }: SidebarViewport,
  priority: 'left' | 'right',
) {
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
