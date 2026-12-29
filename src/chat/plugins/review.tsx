import { useEffect, useRef, useState } from 'react';
import { usePlugins } from './client';
import { activePlugins, featureEnabled, sourceName } from './model';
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
export function useApproval(visible = true) {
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
    const feature = kind === 'react' ? request.operation.surface : featureKinds[kind];
    if (
      !visible ||
      snapshot?.project !== scope.project ||
      snapshot.identity !== scope.identity ||
      snapshot.epoch !== scope.epoch ||
      !install ||
      (feature && command && !featureEnabled(install, feature, command))
    )
      review.finish(false);
  }, [snapshot, review, visible]);
  useEffect(() => {
    if (!review) return;
    const { worklog, kind } = review.request.operation;
    const timeout = window.setTimeout(() => review.finish(false), worklog || kind === 'model.generate' ? 120000 : 300000);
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
  const source =
    review?.request.operation.kind === 'react'
      ? snapshot?.installed.find(
          ({ current }) => current.manifest.key === review.scope.key && current.manifest.hash === review.scope.hash,
        )?.current.source
      : undefined;
  const origin = source ? [sourceName(source), source.url, source.path, source.commit].filter(Boolean).join(' · ') : '';
  return {
    approve,
    dismiss,
    review: visible ? review : null,
    dialog: visible && review ? <Confirm key={review.request.id} review={review} origin={origin} /> : null,
  };
}
