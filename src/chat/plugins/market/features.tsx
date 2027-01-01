import {
  Eye,
  FileCode,
  FilePen,
  FilePlus,
  Keyboard,
  Languages,
  MessagesSquare,
  Palette,
  PanelRight,
  PanelsTopLeft,
  ListTree,
  Puzzle,
  Server,
  Shapes,
  SquareTerminal,
  Terminal,
  Type,
} from 'lucide-react';
import { PluginService, type PluginSnapshot } from '../../../mygo';
import { useShell } from '../../store';
import { Button } from '../../ui/button';
import { Switch } from '../../ui/switch';
import type { CatalogCardHandlers } from './cards';
import { requestPlugin } from '../client';
import { useNavigationLabels } from '../appearance/appearance';
import { VMRecipeButton } from './vm-recipe';
import { DetailRow, Section } from './detail-sections';
import type { PluginListEntry } from './market';
import { ThemeColorSwatch } from './market-artwork';
import { contributionKey, featureEnabled, featureItems, panelFrame, pluginKinds } from '../model';

const glyphs: Record<string, typeof Puzzle> = {
  chat: MessagesSquare,
  themes: Palette,
  terminalThemes: SquareTerminal,
  iconThemes: Shapes,
  panels: PanelRight,
  leftSidebar: PanelsTopLeft,
  newFiles: FilePlus,
  customEditors: FilePen,
  previewProviders: Eye,
  commands: Terminal,
  syntaxes: FileCode,
  fonts: Type,
  languagePacks: Languages,
  vmRecipes: Server,
  keybindings: Keyboard,
  trayItems: ListTree,
};

type Action = { label: string; run: () => void; active?: boolean; disabled?: boolean };

export function PluginFeatures({
  entry,
  snapshot,
  handlers,
}: {
  entry: PluginListEntry;
  snapshot: PluginSnapshot;
  handlers: CatalogCardHandlers;
}) {
  const { shell } = useShell();
  const navigation = useNavigationLabels();
  const { installed, listing } = entry;
  const { manifest } = entry.row.release;
  const { key, hash, tasks } = manifest;
  const { busy, readOnly, run } = handlers;
  const rows = featureItems(manifest);
  const count = tasks.length + rows.length;
  const summary = listing?.contributes ?? [];
  if (!count && !summary.length) return null;

  function row(kind: string, id: string, title: string, detail: string, action?: Action) {
    const Icon = glyphs[kind] ?? Puzzle;
    const colors = listing?.themePreview.find((p) => p.label === title);
    const checked = !!installed && featureEnabled(installed, kind, id);
    const disabled = !installed?.enabled || busy || readOnly || !!manifest.problems.length;
    return (
      <DetailRow
        key={kind + '/' + id}
        title={title}
        icon={colors ? <ThemeColorSwatch background={colors.background} accent={colors.accent} /> : <Icon />}
        detail={detail}
        trailing={
          (action || installed) && (
            <>
              {kind === 'vmRecipes' && installed && (
                <VMRecipeButton key={hash} plugin={key} hash={hash} id={id} disabled={disabled || !checked} />
              )}
              {action && (
                <Button
                  size="xs"
                  variant={action.active ? 'secondary' : 'outline'}
                  disabled={disabled || !checked || action.disabled}
                  onClick={action.run}
                >
                  {action.label}
                </Button>
              )}
              {installed && (
                <Switch
                  aria-label={(pluginKinds[kind] ?? kind) + ' · ' + title}
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={(enabled) => run(() => PluginService.setFeatureEnabled(key, hash, kind, id, enabled))}
                />
              )}
            </>
          )
        }
      />
    );
  }

  return (
    <Section title={navigation.pluginFeatures} count={String(count || summary.length)}>
      {tasks.map((task) =>
        row(
          'chat',
          task.id,
          task.title,
          [task.slash && '/' + task.slash, task.messageAction && '消息菜单'].filter(Boolean).join(' · '),
          {
            label: '打开草稿',
            run: () =>
              requestPlugin({
                kind: 'task',
                manifest,
                task,
                text: '',
                message: false,
                groupId: shell.activeGroupId,
                project: shell.workspace.path,
              }),
          },
        ),
      )}
      {rows.map(({ kind, item, title }) => {
        const { id } = item;
        let action: Action | undefined;
        let description = item.extensions.join(', ');
        if (['themes', 'terminalThemes', 'iconThemes', 'fonts', 'languagePacks'].includes(kind)) {
          if (kind === 'languagePacks') description = '工作台导航';
          const active = snapshot.selected[kind] === contributionKey(manifest, item);
          action = {
            active,
            label: active ? '恢复默认' : '应用',
            run: () => run(() => PluginService.select(key, hash, kind, active ? '' : id)),
          };
        } else if (kind === 'vmRecipes') {
          description = '本机 Multipass · 手动启动';
        } else if (kind === 'commands') {
          description = manifest.items
            .filter((c) => c.kind === 'keybindings' && c.command === id)
            .map((c) => c.key)
            .join(' · ');
          action = { label: '运行命令', run: () => requestPlugin({ kind: 'command', manifest, item }) };
        } else if (kind === 'panels' || kind === 'leftSidebar') {
          const page = kind === 'leftSidebar';
          const mode = panelFrame(item, page);
          description =
            mode === 'native'
              ? '独立原生程序 · 打开即可使用'
              : mode === 'declarative'
                ? '声明式 · 内置组件'
                : mode === 'react'
                  ? 'React · 默认信任'
                  : 'iframe · 沙箱';
          action = {
            label: page ? '打开页面' : '打开面板',
            run: () => requestPlugin({ kind: page ? 'page' : 'panel', manifest, item }),
          };
        } else if (kind === 'mcpServers') {
          description = '允许应用内编程对话查询插件资料；启用后从下一轮对话生效';
        } else if (kind === 'newFiles') {
          action = {
            label: '新建文件',
            disabled: !snapshot.project,
            run: () => requestPlugin({ kind: 'create', manifest, item, path: '' }),
          };
        }
        return row(kind, id, title, [pluginKinds[kind] ?? kind, description].filter(Boolean).join(' · '), action);
      })}
      {!count &&
        summary.map((c, n) => {
          const Icon = glyphs[c.kind] ?? Puzzle;
          const colors = listing?.themePreview.find((p) => p.label === c.name);
          return (
            <DetailRow
              key={n}
              title={c.name}
              icon={colors ? <ThemeColorSwatch background={colors.background} accent={colors.accent} /> : <Icon />}
              detail={[pluginKinds[c.kind] ?? c.kind, c.detail].filter(Boolean).join(' · ')}
            />
          );
        })}
    </Section>
  );
}
