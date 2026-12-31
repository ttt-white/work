import type { GitRecoveryTarget, Workspace } from '../../../../mygo.ts';
import type { RecoveryAction } from './git-recovery.ts';

export type RecoveryContext = { path: string; target: GitRecoveryTarget; action: RecoveryAction; prompt: string };
export function recoveryTarget(workspace: Workspace, action: RecoveryAction): GitRecoveryTarget {
  const { branch, detached, indexVersion, operation } = workspace;
  return {
    branch,
    detached,
    indexVersion: indexVersion ?? '',
    operation: operation?.kind ?? '',
    identity: operation?.identity ?? '',
    action,
  };
}
export function currentRecovery(workspace: Workspace, context: RecoveryContext) {
  return (
    workspace.path === context.path &&
    JSON.stringify(recoveryTarget(workspace, context.action)) === JSON.stringify(context.target)
  );
}

// Bound diagnostic processing independently of the host's stderr cap.
export function cleanDiagnostic(text: string) {
  const escape = String.fromCharCode(27);
  return text
    .replace(new RegExp(escape + '\\[[0-?]*[ -/]*[@-~]', 'g'), '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\t\n]/gu, '')
    .trim();
}
