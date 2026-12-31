import { isRemote } from '@/chat/shared/lib/remote-window';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useChat } from '@/chat/store';
import { CommandEmpty, CommandGroup, CommandItem } from '@/chat/ui/command';
import { Check, Folder, FolderOpen } from 'lucide-react';

import { WorkspaceMenu } from './workspace-menu';

export default function ProjectMenu({ close }: { close: () => void }) {
  const {
    state: { workspace },
    actions,
  } = useChat();
  return (
    <WorkspaceMenu
      label="选择项目"
      listLabel="最近项目"
      defaultValue={workspace.path}
      placeholder="搜索最近项目…"
      tallRows
      footer={
        !isRemote && (
          <CommandItem
            value="__choose_directory__"
            onSelect={() => {
              close();
              void actions.chooseProject();
            }}
          >
            <FolderOpen />
            打开项目文件夹…
          </CommandItem>
        )
      }
    >
      <CommandEmpty className="px-3 py-5 text-xs">{workspace.recent.length ? '未找到匹配项目' : '还没有最近项目'}</CommandEmpty>
      <CommandGroup>
        {workspace.recent.map((project) => (
          <CommandItem
            key={project.path}
            value={project.path}
            keywords={[project.name]}
            onSelect={() => {
              close();
              void actions.openProject(project.path);
            }}
          >
            <Folder className="text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate font-medium" ref={titleOnOverflow(project.name)}>
                {project.name}
              </span>
              <span dir="rtl" className="text-muted-foreground truncate text-left text-xs" ref={titleOnOverflow(project.path)}>
                <bdi dir="ltr">{project.path}</bdi>
              </span>
            </span>
            {project.path === workspace.path && <Check aria-label="当前项目" />}
          </CommandItem>
        ))}
      </CommandGroup>
    </WorkspaceMenu>
  );
}
