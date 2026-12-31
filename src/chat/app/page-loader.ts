import { cachedModule } from '../shared/lib/cached-module';

export const settingsPage = cachedModule(() => import('../features/settings/components/settings-page'));
export const pluginCenterPage = cachedModule(() => import('../plugins/center'));
