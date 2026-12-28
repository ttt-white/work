import { useEffect, useRef, useState } from 'react';
import { usePlugins } from './client';
import { activePlugins, featureEnabled } from './model';
import { PluginService, type Manifest, type PluginOperation, type PluginRef, type PluginRequest } from '@/mygo';
import { Confirm, type Review } from './approval-dialog';

const featureKinds: Record<string, string> = {
  agent: 'chat',
  automation: 'chat',
  command: 'commands',
  open: 'customEditors',
  save: 'customEditors',
  create: 'newFiles',
};

// Keep the approval owned by the initiating surface. Dismissing or unmounting
// the surface always retires the host's pending operation.
export function useApproval() {
  const [review, setReview] = useState<Review | null>(null);
  const { snapshot } = usePlugins();
  const active = useRef<Review | null>(null);
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
      active.current?.finish(false);
    },
    [],
  );
  useEffect(() => {
    if (!review) return;
    const { scope, request } = review;
    const install = activePlugins(snapshot).find(
      (i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash,
    );
    const { kind, command } = request.operation;
    const feature = featureKinds[kind];
    if (
      snapshot?.project !== scope.project ||
      snapshot.identity !== scope.identity ||
      snapshot.epoch !== scope.epoch ||
      !install ||
      (feature && command && !featureEnabled(install, feature, command))
    )
      review.finish(false);
  }, [snapshot, review]);
  useEffect(() => {
    if (!review) return;
    const timeout = window.setTimeout(() => review.finish(false), review.request.operation.worklog ? 120000 : 300000);
    return () => clearTimeout(timeout);
  }, [review]);
  function dismiss(id: string) {
    if (active.current?.request.id === id) active.current.finish(false);
  }
  async function approve(
    manifest: Manifest,
    scope: PluginRef,
    operation: PluginOperation,
    issued?: PluginRequest,
    stillCurrent?: () => boolean,
  ) {
    const sequence = ++serial.current;
    active.current?.finish(false);
    const request = issued ?? (await PluginService.review(scope, operation));
    const cancel = () => void PluginService.cancel(request.id).catch(() => {});
    if (sequence !== serial.current || (stillCurrent && !stillCurrent())) {
      cancel();
      return null;
    }
    return new Promise<PluginRequest | null>((resolve) => {
      const next: Review = {
        manifest,
        scope,
        request,
        finish(ok) {
          if (active.current !== next) return;
          active.current = null;
          setReview(null);
          if (!ok) cancel();
          resolve(ok ? request : null);
        },
      };
      active.current = next;
      setReview(next);
    });
  }
  return { approve, dismiss, dialog: review ? <Confirm key={review.request.id} review={review} /> : null };
}
