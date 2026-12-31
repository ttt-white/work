import { useState } from 'react';
import { PluginService } from '../../../mygo';
import { FileTypeIcon } from '../../features/files/components/file-type-icon';
import { SettingsRow } from '../../features/settings/components/settings-layout';
import { useShellActions } from '../../store';
import { SelectField } from '../../ui/select';
import { pluginError, refreshPlugins, usePlugins } from '../client';
import { contributionKey, contributions } from '../model';

export function IconThemeSetting() {
  const { snapshot } = usePlugins();
  const actions = useShellActions();
  const [saving, setSaving] = useState(false);
  const choices = contributions(snapshot, 'iconThemes');
  if (!choices.length) return null;
  const selected = snapshot?.selected['iconThemes'] ?? '';
  const options = choices.map(({ manifest, item }) => ({
    value: contributionKey(manifest, item),
    label: item.title,
    description: manifest.name,
  }));
  const change = async (target: string) => {
    if (target === selected || saving) return;
    const next = choices.find(({ manifest, item }) => contributionKey(manifest, item) === target);
    if (target && !next) return;
    setSaving(true);
    try {
      await PluginService.selectAppearance([{ kind: 'iconThemes', expected: selected, target, hash: next?.manifest.hash ?? '' }]);
    } catch (error) {
      actions.notifyToast(pluginError(error));
    } finally {
      await refreshPlugins();
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      title="文件图标主题"
      description="用于文件、文件夹、编辑器标签和搜索结果"
      icon={<FileTypeIcon path="src" directory open className="size-4" />}
      control={
        <>
          <div className="hidden items-center gap-2 sm:flex" aria-hidden="true">
            {['app.tsx', 'package.json', 'README.md'].map((path) => (
              <FileTypeIcon key={path} path={path} className="size-4" />
            ))}
          </div>
          <SelectField
            label="文件图标主题"
            className="w-36 max-w-[35vw]"
            disabled={saving}
            value={options.some((option) => option.value === selected) ? selected : ''}
            options={[{ value: '', label: '内置图标' }, ...options]}
            change={(value) => void change(value)}
          />
        </>
      }
    />
  );
}
