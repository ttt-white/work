import { AddProjectMenu } from './add-project-menu';
import { FolderPlus, GitBranchPlus, PanelLeft } from 'lucide-react';
import logo from '../../../icons/workbench.svg?no-inline';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { ShortcutKeyCombo } from '@/chat/ui/shortcut-key-combo';

import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { shortcutParts } from '@/chat/shared/lib/keyboard-bindings';

export function WorkspaceLanding({ onCreate }: { onCreate: (trigger: HTMLButtonElement) => void }) {
  const { shell, actions } = useShell();
  const projects = shell.workspace.recent;
  const create = projects.length && projects.every((project) => project.branch) ? '创建工作树' : '创建工作区';
  const { chords } = useKeyboardBindings();
  const shortcuts = [
    { label: create, chord: chords.create[0] },
    { label: '上一个工作区', chord: chords.previous[0] },
    { label: '下一个工作区', chord: chords.next[0] },
  ];
  const disabled = shell.workspaceBusy || shell.gitBusy;
  return (
    <div
      data-workspace-landing={shell.workspaceView}
      className="bg-background scrollbar-sleek @container absolute inset-0 grid grid-cols-1 grid-rows-[1fr_auto_1fr] justify-items-center overflow-auto wrap-anywhere"
    >
      {!shell.sidebarOpen ? (
        <Button
          size="icon-sm"
          variant="ghost-muted"
          className="absolute top-1 left-2 min-[761px]:hidden"
          aria-label="打开项目列表"
          onClick={() => actions.setSidebarOpen(true)}
        >
          <PanelLeft />
        </Button>
      ) : null}
      <div className="row-start-2 w-full max-w-lg min-w-0 px-8 @max-xs:px-4">
        <div className="flex flex-col items-center gap-4 py-8 @max-xs:gap-3 @max-xs:py-4">
          <img src={logo} className="size-16 @max-xs:size-12" alt="" />
          <h1 className="text-foreground text-2xl font-semibold tracking-tight">你的下一个工作区</h1>
          <p className="text-muted-foreground text-center text-[13px]">
            {projects.length ? '从侧边栏中选择一个工作区开始' : '添加一个项目以开始'}
          </p>
          <div className="flex max-w-full flex-wrap items-center justify-center gap-2 @max-xs:w-full @max-xs:flex-col">
            <AddProjectMenu>
              <Button size="landing" disabled={disabled}>
                <FolderPlus data-icon="inline-start" />
                添加项目
              </Button>
            </AddProjectMenu>
            <Button variant="landing" size="landing" disabled={disabled} onClick={(event) => onCreate(event.currentTarget)}>
              <GitBranchPlus data-icon="inline-start" />
              {create}
            </Button>
          </div>
          <div className="mt-4 flex w-full max-w-xs flex-col gap-2 @max-xs:mt-2">
            {shortcuts.map(
              ({ label, chord }) =>
                chord && (
                  <div
                    key={label}
                    className="grid grid-cols-[1fr_auto] items-center gap-3 @max-xs:grid-cols-1 @max-xs:justify-items-center @max-xs:gap-1 @max-xs:text-center"
                  >
                    <span className="text-muted-foreground text-[13px]">{label}</span>
                    <ShortcutKeyCombo
                      keys={shortcutParts(chord)}
                      className="@max-xs:max-w-full @max-xs:flex-wrap @max-xs:justify-center"
                    />
                  </div>
                ),
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
