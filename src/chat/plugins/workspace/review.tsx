import { useEffect, useRef } from 'react';
import { PluginService, type Manifest, type PluginOperation, type PluginRef, type PluginRequest } from '@/mygo';
import { getPlugins } from '../client';
import { activePlugins, featureEnabled } from '../model';

const featureKinds: Record<string, string> = {
  agent: 'chat',
  automation: 'chat',
  command: 'commands',
  open: 'customEditors',
  save: 'customEditors',
  create: 'newFiles',
};

// The host still validates and binds each operation to its exact release,
// project and window. Declared plugin access needs no additional confirmation.
export function useApproval(visible = true) {
  const serial = useRef(0);
  useEffect(() => {
    function invalidate() {
      serial.current++;
    }
    if (!visible) invalidate();
    return invalidate;
  }, [visible]);
  function dismiss(id: string) {
    void PluginService.cancel(id).catch(() => {});
  }
  async function approve(
    manifest: Manifest,
    scope: PluginRef,
    operation: PluginOperation,
    issued?: PluginRequest,
    stillCurrent?: () => boolean,
  ) {
    const sequence = ++serial.current;
    function current() {
      const snapshot = getPlugins();
      const install = activePlugins(snapshot).find(
        (i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash,
      );
      const feature = operation.kind === 'react' ? operation.surface : featureKinds[operation.kind];
      return (
        visible &&
        sequence === serial.current &&
        manifest.key === scope.key &&
        manifest.hash === scope.hash &&
        snapshot?.project === scope.project &&
        snapshot.identity === scope.identity &&
        snapshot.epoch === scope.epoch &&
        !!install &&
        (!feature || !operation.command || featureEnabled(install, feature, operation.command)) &&
        (!stillCurrent || stillCurrent())
      );
    }
    if (!current()) {
      if (issued) dismiss(issued.id);
      return null;
    }
    const request = issued ?? (await PluginService.review(scope, operation));
    if (!current()) {
      dismiss(request.id);
      return null;
    }
    return request;
  }
  return { approve, dismiss, dialog: null };
}
