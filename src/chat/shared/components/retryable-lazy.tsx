import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { cachedModule } from '../lib/cached-module';
import { Button } from '../../ui/button';
import { PageState } from '../../ui/page-state';
import { Dialog, DialogContent, DialogTitle } from '../../ui/dialog';
import { ActionPopover } from './action-popover';
import type { ActionPopoverAnchor } from '../lib/action-popover';

type Loader<P> = () => Promise<{ default: ComponentType<P> }>;
type RecoveryProps = { onLoadErrorClose?: () => void; loadingFallback?: ReactNode };

// Suspense handles loading. Catch a rejection next to the optional view so
// navigation, the composer and other panes stay mounted. React.lazy remembers
// rejections, so both retrying and reopening must get a fresh lazy instance.
export function retryableLazy<P extends object>(
  label: string,
  load: Loader<P>,
  options: {
    preloaded?: () => ComponentType<P> | undefined;
    wrapError?: (alert: ReactNode, props: Readonly<P & RecoveryProps>) => ReactNode;
  } = {},
) {
  const source = cachedModule(load);
  const view = () => options.preloaded?.() ?? source.cached?.default ?? lazy(source.load);
  return class LazyRegion extends Component<P & RecoveryProps> {
    static preload() {
      void source.load().catch(() => {});
    }

    override state = { failed: false, View: view() };

    static getDerivedStateFromError() {
      return { failed: true };
    }

    override render() {
      const { View, failed } = this.state;
      const { loadingFallback, onLoadErrorClose, ...props } = this.props;
      // Keep the boundary mounted while the first import suspends. Otherwise
      // React can throw away its state and keep starting the failed request.
      if (!failed)
        return (
          <Suspense fallback={loadingFallback ?? null}>
            <View {...(props as P)} />
          </Suspense>
        );
      const alert = (
        <PageState
          state="error"
          title={label + '加载失败'}
          description="请重试加载。当前页面的其他内容仍可使用。"
          className="m-auto max-w-sm"
        >
          <Button type="button" variant="outline" size="sm" onClick={() => this.setState({ failed: false, View: view() })}>
            重试
          </Button>
          {onLoadErrorClose && (
            <Button type="button" variant="ghost" size="sm" onClick={onLoadErrorClose}>
              关闭
            </Button>
          )}
        </PageState>
      );
      return options.wrapError ? options.wrapError(alert, this.props) : alert;
    }
  };
}

// A dialog normally owns its portal. If importing it fails, show the recovery
// controls in a separate portal so they cannot be clipped by the sidebar.
export function retryableDialog<P extends object>(label: string, load: Loader<P>, dismiss?: (props: P) => void) {
  return retryableLazy(label, load, {
    wrapError: (alert, props) => (
      <Dialog
        open
        onOpenChange={(open) => {
          if (open) return;
          if (props.onLoadErrorClose) props.onLoadErrorClose();
          else dismiss?.(props);
        }}
      >
        <DialogContent aria-describedby={undefined} showClose={!props.onLoadErrorClose} className="max-w-sm">
          <DialogTitle className="sr-only">{label}加载失败</DialogTitle>
          {alert}
        </DialogContent>
      </Dialog>
    ),
  });
}

// A failed import keeps the same presentation as the operation it belongs to.
export function retryableAction<P extends object>(
  label: string,
  load: Loader<P>,
  options: {
    dismiss: (props: P) => void;
    anchor: (props: P) => ActionPopoverAnchor | undefined;
    modal?: (props: P) => boolean;
  },
) {
  return retryableLazy(label, load, {
    wrapError: (alert, props) => {
      const close = () => (props.onLoadErrorClose ? props.onLoadErrorClose() : options.dismiss(props));
      if (options.modal?.(props))
        return (
          <Dialog open onOpenChange={(open) => !open && close()}>
            <DialogContent aria-describedby={undefined} className="max-w-sm">
              <DialogTitle className="sr-only">{label}加载失败</DialogTitle>
              {alert}
            </DialogContent>
          </Dialog>
        );
      return (
        <ActionPopover anchor={options.anchor(props)} title={label + '加载失败'} onClose={close}>
          {alert}
        </ActionPopover>
      );
    },
  });
}
