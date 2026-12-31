import type { PluginSnapshot } from '../../../../mygo.ts';
import { activePlugins, featureEnabled } from '../../../plugins/model.ts';

export type ActionGrant = { token: string; confirmed: boolean; extraConfirmed: boolean };
export function automationActions(snapshot: PluginSnapshot | null) {
  return activePlugins(snapshot).flatMap((install) => {
    const {
      current: { manifest },
      worklogSince,
    } = install;
    return manifest.items
      .filter((c) => c.kind === 'automationActions' && featureEnabled(install, c.kind, c.id))
      .map((c) => {
        const disabled =
          (c.action === 'worklog.summarize' && !worklogSince) ||
          ((c.action === 'build.pipeline' || c.action === 'worker.run') && !install.trusted);
        return {
          value: manifest.key + '/' + c.id,
          label: manifest.name + ' · ' + c.title + (disabled ? '（请先授权）' : ''),
          hash: manifest.hash,
          handler: c.action,
          disabled,
        };
      });
  });
}
