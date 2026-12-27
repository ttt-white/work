import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { isRemote } from '../lib/remote-window';
import { Check, Folder, FolderOpen } from 'lucide-react';
import { useChat } from '@/chat/store';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';

export default function ProjectMenu({ close }: { close: () => void }) {
  const {
    state: { workspace },
    actions,
  } = useChat();
  return (
    <Command surface="inline" density="model" label="选择项目">
      <CommandInput autoFocus variant="switcher" placeholder="搜索最近项目…" aria-label="搜索最近项目" />
      <CommandList className="max-h-[min(40vh,18rem)]">
        <CommandEmpty className="text-muted-foreground px-3 py-5 text-center text-xs">
          {workspace.recent.length ? '未找到匹配项目' : '还没有最近项目'}
        </CommandEmpty>
        <CommandGroup heading="最近项目">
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
              <Folder />
              <span className="max-w-1/2 shrink-0 truncate">{project.name}</span>
              <span
                dir="rtl"
                className="text-muted-foreground min-w-0 flex-1 truncate text-left text-xs"
                ref={titleOnOverflow(project.path)}
              >
                {project.path}
              </span>
              {project.path === workspace.path && <Check aria-label="当前项目" />}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
      {!isRemote && (
        <CommandGroup forceMount className="border-t">
          <CommandItem
            forceMount
            value="__choose_directory__"
            onSelect={() => {
              close();
              void actions.chooseProject();
            }}
          >
            <FolderOpen />
            打开项目文件夹…
          </CommandItem>
        </CommandGroup>
      )}
    </Command>
  );
}
