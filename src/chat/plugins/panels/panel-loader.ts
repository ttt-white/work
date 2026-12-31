import { retryableLazy } from '../../shared/components/retryable-lazy';
import { cachedModule } from '../../shared/lib/cached-module';
import type { PluginRef } from '../../../mygo';
import { panelFrame, type Extension } from '../model';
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
export const NativePage = retryableLazy<PanelRenderProps>('插件原生页面', () => import('./native-page'));
export const Frame = retryableLazy<PanelRenderProps>('插件面板', () => import('./frame'));
export const DeclarativePanel = retryableLazy<PanelRenderProps>('声明式界面', () => import('./declarative-panel'));
export const pluginPages = cachedModule(() => import('./pages'));

export function preloadPluginPage(panel: Extension, trigger: HTMLElement) {
  void pluginPages.load().catch(() => {});
  const mode = panelFrame(panel.item, true);
  if (mode === 'native') return NativePage.preload();
  if (mode === 'react') ReactPanel.preload();
  else if (mode === 'declarative') DeclarativePanel.preload();
  else Frame.preload();
  preparePageAsset(panel, trigger);
}
