import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import * as HostMenu from '../../src/chat/ui/dropdown-menu';
import * as HostPopover from '../../src/chat/ui/popover';
import * as HostSelect from '../../src/chat/ui/select';
import * as PluginMenu from '../../packages/plugin-sdk/ui/components/ui/dropdown-menu';
import * as PluginPopover from '../../packages/plugin-sdk/ui/components/ui/popover';
import * as PluginSelect from '../../packages/plugin-sdk/ui/components/ui/select';
import * as Context from '../../src/chat/ui/context-menu';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../../src/chat/ui/dialog';
import { SearchPicker } from '../../src/chat/ui/search-picker';
import { Button } from '../../src/chat/ui/button';
import { TooltipProvider } from '../../src/chat/ui/tooltip';
import '../../src/styles/index.css';

const choices = Array.from({ length: 80 }, (_, i) => ({ value: String(i), label: '选项 ' + i }));
const candidates = choices.map((choice) => ({ id: choice.value, label: choice.label }));

function Controls({ plugin = false, prefix }: { plugin?: boolean; prefix: string }) {
  const M = plugin ? PluginMenu : HostMenu;
  const P = plugin ? PluginPopover : HostPopover;
  const S = plugin ? PluginSelect : HostSelect;
  const [value, select] = useState('0');
  const [count, increment] = useState(0);
  const run = () => increment((n) => n + 1);
  return (
    <section aria-label={prefix} className="flex flex-col gap-2">
      <output aria-label={prefix + '操作结果'}>{count}</output>
      <M.DropdownMenu>
        <M.DropdownMenuTrigger asChild>
          <Button>{prefix}菜单</Button>
        </M.DropdownMenuTrigger>
        <M.DropdownMenuContent aria-labelledby={undefined} aria-label={prefix + '菜单内容'} align="start">
          <M.DropdownMenuGroup>
            <M.DropdownMenuItem onSelect={run}>执行</M.DropdownMenuItem>
            <M.DropdownMenuSub>
              <M.DropdownMenuSubTrigger>第一层</M.DropdownMenuSubTrigger>
              <M.DropdownMenuSubContent aria-labelledby={undefined} aria-label={prefix + '第一层'}>
                <M.DropdownMenuGroup>
                  <M.DropdownMenuItem onSelect={run}>选择第一层</M.DropdownMenuItem>
                  <M.DropdownMenuSub>
                    <M.DropdownMenuSubTrigger>第二层</M.DropdownMenuSubTrigger>
                    <M.DropdownMenuSubContent aria-labelledby={undefined} aria-label={prefix + '第二层'}>
                      <M.DropdownMenuGroup>
                        <M.DropdownMenuItem onSelect={run}>选择第二层</M.DropdownMenuItem>
                      </M.DropdownMenuGroup>
                    </M.DropdownMenuSubContent>
                  </M.DropdownMenuSub>
                </M.DropdownMenuGroup>
              </M.DropdownMenuSubContent>
            </M.DropdownMenuSub>
            <M.DropdownMenuSub>
              <M.DropdownMenuSubTrigger>另一个分组</M.DropdownMenuSubTrigger>
              <M.DropdownMenuSubContent aria-labelledby={undefined} aria-label={prefix + '另一个分组'}>
                <M.DropdownMenuGroup>
                  <M.DropdownMenuItem onSelect={run}>选择另一个分组</M.DropdownMenuItem>
                </M.DropdownMenuGroup>
              </M.DropdownMenuSubContent>
            </M.DropdownMenuSub>
            <M.DropdownMenuSub>
              <M.DropdownMenuSubTrigger disabled>不可用分组</M.DropdownMenuSubTrigger>
              <M.DropdownMenuSubContent aria-labelledby={undefined} aria-label="不应打开">
                <M.DropdownMenuGroup>
                  <M.DropdownMenuItem>不可用操作</M.DropdownMenuItem>
                </M.DropdownMenuGroup>
              </M.DropdownMenuSubContent>
            </M.DropdownMenuSub>
          </M.DropdownMenuGroup>
        </M.DropdownMenuContent>
      </M.DropdownMenu>
      <P.Popover>
        <P.PopoverTrigger asChild>
          <Button>{prefix}弹出层</Button>
        </P.PopoverTrigger>
        <P.PopoverContent aria-labelledby={undefined} aria-label={prefix + '弹出内容'}>
          <input aria-label={prefix + '弹出输入'} />
        </P.PopoverContent>
      </P.Popover>
      <S.SelectField label={prefix + '选择框'} value={value} change={select} options={choices} />
      <div className="flex flex-wrap gap-2">
        <S.SelectField
          label={prefix + '关闭窗口时'}
          value="background"
          change={() => {}}
          size="sm"
          density="compact"
          className="w-auto"
          options={{ quit: '直接退出', background: '后台运行' }}
        />
        <S.SelectField
          label={prefix + '长名称'}
          value="long"
          change={() => {}}
          className="w-24"
          options={{ long: '很长的项目名称'.repeat(24), short: '短名称' }}
        />
      </div>
      {!plugin && (
        <SearchPicker
          label={prefix + '搜索选择'}
          placeholder="搜索候选"
          empty="无结果"
          items={candidates}
          value={value}
          change={select}
        />
      )}
    </section>
  );
}

function Fixture() {
  return (
    <main className="flex h-full flex-col gap-4 overflow-auto p-4">
      <div className="grid grid-cols-2 gap-4">
        <Controls prefix="宿主" />
        <Controls prefix="插件" plugin />
      </div>
      <Context.Root>
        <Context.Trigger asChild>
          <Button>右键菜单目标</Button>
        </Context.Trigger>
        <Context.Portal>
          <Context.Content aria-labelledby={undefined} aria-label="右键操作" className="work-menu">
            <Context.Sub>
              <Context.SubTrigger className="tab-context-item">右键分组</Context.SubTrigger>
              <Context.Portal>
                <Context.SubContent aria-labelledby={undefined} aria-label="右键子菜单" className="work-menu">
                  <Context.Item className="tab-context-item">右键操作项</Context.Item>
                </Context.SubContent>
              </Context.Portal>
            </Context.Sub>
          </Context.Content>
        </Context.Portal>
      </Context.Root>
      <Dialog>
        <DialogTrigger asChild>
          <Button>模态编辑器</Button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>模态编辑器</DialogTitle>
          <Controls prefix="嵌套" />
        </DialogContent>
      </Dialog>
      <input aria-label="外部输入" />
      <div aria-label="长对话">
        {Array.from({ length: 160 }, (_, i) => (
          <article key={i}>
            <h3>记录 {i}</h3>
            <p>检查菜单展开、选择、键盘操作和焦点恢复。</p>
            <pre>
              <code>const ready = true;</code>
            </pre>
            <ul>
              <li>保留草稿</li>
              <li>保持阅读位置</li>
            </ul>
          </article>
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <Fixture />
  </TooltipProvider>,
);
