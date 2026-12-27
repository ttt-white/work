/** Keep the originating list and task tab when a run opens, so Escape can return to the right place. */
export type AutomationLocation = {
  taskId: string;
  runId: string;
  dashboard: boolean;
  history: boolean;
};

export function automationLocation(taskId = '', runId = ''): AutomationLocation {
  return { taskId, runId, dashboard: !taskId && !!runId, history: false };
}

export function sameAutomationPage(left: AutomationLocation, right: AutomationLocation) {
  if (left.runId || right.runId) return left.runId === right.runId;
  if (left.taskId || right.taskId) return left.taskId === right.taskId && left.history === right.history;
  return left.dashboard === right.dashboard;
}

export function automationParent(route: AutomationLocation): AutomationLocation | null {
  if (route.runId) return { ...route, runId: '' };
  if (route.history) return { ...route, history: false };
  if (route.taskId) return { ...route, taskId: '', history: false };
  return null;
}
