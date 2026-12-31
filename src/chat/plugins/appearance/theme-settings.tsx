import { ChevronRight, Monitor, Moon, Palette, Sun, Terminal } from 'lucide-react';
import { useId, useState } from 'react';
import { PluginService } from '../../../mygo';
import { SettingsRow } from '../../features/settings/components/settings-layout';
import { ThemeStylePicker } from '../../features/settings/components/theme-style-picker';
import type { ThemeStyle } from '../../features/settings/lib/theme-styles';
import { useShellFields, type ThemeMode } from '../../store';
import { SelectField } from '../../ui/select';
import { Switch } from '../../ui/switch';
import { localPlugins, pluginError, refreshPlugins, usePlugins } from '../client';
import { contributionKey, contributions } from '../model';

const builtins: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
];

export function ThemeSettings() {
  const { shell, actions } = useShellFields('theme', 'themeMode', 'themeStyle', 'transparencyEffects');
  const { snapshot } = usePlugins();
  const [saving, setSaving] = useState(false);
  const transparencyDescription = useId();
  const plugins = localPlugins();
  const themes = plugins ? contributions(snapshot, 'themes') : [];
  const terminals = plugins ? contributions(snapshot, 'terminalThemes') : [];
  const selected = snapshot?.selected['themes'] ?? '';
  const terminal = snapshot?.selected['terminalThemes'] ?? '';
  const active = themes.find(({ manifest, item }) => contributionKey(manifest, item) === selected);
  const options = (choices: typeof themes) =>
    choices.map(({ manifest, item }) => ({
      value: contributionKey(manifest, item),
      label: item.title,
      description: manifest.name,
    }));

  const change = async (kind: 'themes' | 'terminalThemes', value: string) => {
    if (saving) return;
    const builtin = kind === 'themes' ? builtins.find((item) => 'builtin:' + item.value === value) : undefined;
    const target = builtin ? '' : value;
    const current = kind === 'themes' ? selected : terminal;
    const choices = kind === 'themes' ? themes : terminals;
    const next = choices.find(({ manifest, item }) => contributionKey(manifest, item) === target);
    if (target && !next) return;
    setSaving(true);
    try {
      if (current !== target) {
        await PluginService.selectAppearance([{ kind, expected: current, target, hash: next?.manifest.hash ?? '' }]);
        await refreshPlugins();
      }
      if (builtin) actions.setTheme(builtin.value);
    } catch (error) {
      actions.notifyToast(pluginError(error));
      await refreshPlugins();
    } finally {
      setSaving(false);
    }
  };
  const changeStyle = async (style: ThemeStyle) => {
    if (saving) return;
    setSaving(true);
    try {
      if (selected) {
        await PluginService.selectAppearance([{ kind: 'themes', expected: selected, target: '', hash: '' }]);
        await refreshPlugins();
      }
      actions.setThemeStyle(style);
    } catch (error) {
      actions.notifyToast(pluginError(error));
      await refreshPlugins();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ThemeStylePicker
        value={active ? null : shell.themeStyle}
        mode={shell.theme}
        disabled={saving}
        onChange={(style) => void changeStyle(style)}
      />
      <SettingsRow
        icon={<Palette className="size-4" />}
        title="外观模式"
        description={
          active
            ? '来自 ' + active.manifest.name + '，使用主题自带的界面配色'
            : shell.themeMode === 'system'
              ? '随系统外观自动切换，当前为' + (shell.theme === 'dark' ? '深色' : '浅色')
              : '选择浅色、深色或跟随系统，修改立即生效并自动保存'
        }
        control={
          <SelectField
            label="外观模式"
            className="w-44 max-w-[45vw]"
            disabled={saving}
            value={active ? selected : 'builtin:' + shell.themeMode}
            options={[
              ...builtins.map(({ value, label, icon: Icon }) => ({ value: 'builtin:' + value, label, icon: <Icon /> })),
              ...options(themes),
            ]}
            change={(value) => void change('themes', value)}
          />
        }
      />
      <SettingsRow
        title="透明效果"
        description={<span id={transparencyDescription}>关闭玻璃透明效果，使用实色背景帮助阅读</span>}
        control={
          <Switch
            aria-label="透明效果"
            aria-describedby={transparencyDescription}
            checked={shell.transparencyEffects}
            onCheckedChange={actions.setTransparencyEffects}
          />
        }
      />
      {terminals.length > 0 && (
        <SettingsRow
          icon={<Terminal className="size-4" />}
          title="终端主题"
          description="应用到所有终端；使用内置配色时保留各终端自己的外观设置"
          control={
            <SelectField
              label="终端主题"
              className="w-44 max-w-[45vw]"
              disabled={saving}
              value={terminal}
              options={[{ value: '', label: '内置终端配色' }, ...options(terminals)]}
              change={(value) => void change('terminalThemes', value)}
            />
          }
        />
      )}
      {plugins && (
        <SettingsRow
          title="更多主题"
          description="在插件中心安装和管理界面、终端及文件图标主题"
          control={<ChevronRight className="text-muted-foreground size-4" />}
          onClick={() => actions.setSettingsSection('plugins')}
        />
      )}
    </>
  );
}
