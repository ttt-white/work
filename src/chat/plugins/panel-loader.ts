import { retryableLazy } from '../components/retryable-lazy';
import type { PluginRef } from '../../mygo';
import { panelFrame, type Extension } from './model';
import { preparePageAsset } from './page-assets';
import type { PageLifecycle } from './page-lifecycle';

export type PanelRenderProps = {
  scope: PluginRef;
  extension: Extension;
  page: boolean;
  lifecycle?: PageLifecycle | undefined;
  previewTheme?: string | undefined;
};

export const ReactPanel = retryableLazy<PanelRenderProps>('插件 React 界面', () => import('./react-panel'));
export const Frame = retryableLazy<PanelRenderProps>('插件面板', () => import('./frame'));
export const DeclarativePanel = retryableLazy<PanelRenderProps>('声明式界面', () => import('./declarative-panel'));

export function preloadPluginPage(panel: Extension, trigger: HTMLElement) {
  const mode = panelFrame(panel.item, true);
  if (mode === 'react') ReactPanel.preload();
  else if (mode === 'declarative') DeclarativePanel.preload();
  else Frame.preload();
  preparePageAsset(panel, trigger);
}
