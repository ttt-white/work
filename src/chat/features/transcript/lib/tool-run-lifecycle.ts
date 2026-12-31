import type { ToolRun } from '../../../types';

/** A stopped turn interrupts unfinished calls, not calls with a recorded outcome. */
export function interruptRunningTools(run: ToolRun): ToolRun {
  if (!run.lines.some((line) => line.lifecycle === 'running')) return run;
  return {
    ...run,
    lines: run.lines.map((line) => (line.lifecycle === 'running' ? { ...line, lifecycle: 'interrupted' } : line)),
  };
}
