import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '../../src/chat/ui/button';
import { Input } from '../../src/chat/ui/input';
import { Textarea } from '../../src/chat/ui/textarea';
import { TooltipProvider } from '../../src/chat/ui/tooltip';
import * as Menu from '../../src/chat/ui/context-menu';
import * as Dialog from '../../src/chat/ui/dialog-base';
import * as Alert from '../../src/chat/ui/alert-dialog-base';
import { ContextMenu, type ContextMenuState } from '../../src/chat/shared/components/context-menu';
import { NumberField } from '../../src/chat/ui/number-field';
import { ColorPicker } from '../../src/chat/ui/color-picker';
import { Progress } from '../../src/chat/ui/progress';
import { Command, CommandInput, CommandList, CommandGroup, CommandItem } from '../../src/chat/ui/command';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/chat/ui/tabs';
import { Toggle } from '../../src/chat/ui/toggle';
import { SearchPicker } from '../../src/chat/ui/search-picker';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../src/chat/ui/collapsible';
import '../../src/styles/index.css';

function Fixture() {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [number, setNumber] = useState<number | null>(0);
  const [color, setColor] = useState('#0066d6');
  const [selection, select] = useState('one');
  return (
    <main className="flex h-full flex-col items-start gap-4 overflow-auto p-4">
      <Menu.Root>
        <Menu.Trigger asChild>
          <Button>默认右键菜单</Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content aria-label="默认操作">
            <Menu.Label>项目操作</Menu.Label>
            <Menu.Item>打开项目</Menu.Item>
            <Menu.Item disabled>暂不可用</Menu.Item>
            <Menu.Separator />
            <Menu.Sub>
              <Menu.SubTrigger>更多操作</Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent aria-label="默认子操作">
                  <Menu.Item>复制路径</Menu.Item>
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <Button
        onClick={(event) => {
          const r = event.currentTarget.getBoundingClientRect();
          setMenu({
            x: r.left,
            y: r.bottom,
            label: '文件操作',
            items: [
              { id: 'open', label: '打开文件', onSelect: () => {} },
              {
                id: 'more',
                kind: 'submenu',
                label: '更多文件操作',
                items: [
                  { id: 'copy', label: '复制名称', onSelect: () => {} },
                  { id: 'reveal', label: '显示位置', onSelect: () => {} },
                ],
              },
            ],
          });
        }}
      >
        自定义文件菜单
      </Button>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <NumberField label="数值设置" min={0} max={10} value={number} onChange={setNumber} />
      <output aria-label="已保存数值">{number}</output>
      <ColorPicker label="项目颜色" value={color} onChange={setColor} />
      <Progress aria-label="超出进度" value={120} />
      <Progress aria-label="未知进度" value={Number.NaN} />
      <SearchPicker
        label="选择项目"
        placeholder="搜索项目"
        empty="无结果"
        items={[
          { id: 'one', label: '项目一' },
          { id: 'two', label: '项目二' },
        ]}
        value={selection}
        change={select}
      />
      <Tabs defaultValue="general">
        <TabsList aria-label="类别">
          <TabsTrigger value="general">常规</TabsTrigger>
          <TabsTrigger value="advanced">高级</TabsTrigger>
        </TabsList>
        <TabsContent value="general">常规内容</TabsContent>
        <TabsContent value="advanced">高级内容</TabsContent>
      </Tabs>
      <Toggle aria-label="自动换行" size="xs">
        换行
      </Toggle>
      <Collapsible>
        <CollapsibleTrigger variant="summary">更多设置</CollapsibleTrigger>
        <CollapsibleContent>详细设置</CollapsibleContent>
      </Collapsible>
      <Command density="model" className="h-auto w-72">
        <CommandInput aria-label="快速搜索" placeholder="快速搜索" />
        <CommandList>
          <CommandGroup heading="操作">
            <CommandItem>一个能够在放大文字时完整显示的长操作名称</CommandItem>
            <CommandItem>打开文件</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
      {(['default', 'switcher', 'pill', 'picker'] as const).map((variant) => (
        <Command key={variant} data-search-example={variant} className="h-auto w-72 max-w-full shrink-0">
          <CommandInput
            variant={variant}
            aria-label={variant + ' 搜索'}
            placeholder="搜索所有模型和智能体…"
            trailing={
              <Button variant="ghost" size="icon-xs" aria-label={variant + ' 刷新'}>
                ↻
              </Button>
            }
          />
          <CommandList>
            <CommandItem>项目模型</CommandItem>
          </CommandList>
        </Command>
      ))}
      {(['embedded', 'plain', 'nested'] as const).map((surface) => {
        const input = (
          <Input
            surface={surface === 'plain' ? 'plain' : 'embedded'}
            aria-label={surface + ' 组合搜索'}
            className="min-w-0 flex-1 text-xs"
            placeholder="搜索设置"
          />
        );
        return (
          <div key={surface} data-field-search-example={surface} className="work-search w-72 max-w-full">
            <span aria-hidden="true">⌕</span>
            {surface === 'nested' ? <div className="relative min-w-0 flex-1">{input}</div> : input}
            <Button variant="ghost" size="icon-xs" aria-label={surface + ' 搜索操作'}>
              ↻
            </Button>
          </div>
        );
      })}
      {(['plain', 'composite'] as const).map((variant) => (
        <div
          key={variant}
          data-field-search-example={'textarea-' + variant}
          className="work-compound-field border-border flex w-72 max-w-full items-center gap-2 rounded-lg border px-2 py-1"
        >
          <Textarea
            variant={variant}
            rows={1}
            aria-label={variant + ' 组合文本'}
            className="min-h-6 min-w-0 flex-1 bg-transparent text-xs"
          />
          <Button variant="ghost" size="icon-xs" aria-label={variant + ' 文本操作'}>
            ↻
          </Button>
        </div>
      ))}
      <Input aria-label="独立输入框" className="w-72 max-w-full" placeholder="独立输入框" />
      <Dialog.Root>
        <Dialog.Trigger asChild>
          <Button>自定义长对话框</Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
          <Dialog.Content className="work-dialog fixed top-1/2 left-1/2 z-50 w-[600px] -translate-1/2 p-4">
            <Dialog.Title>长对话框</Dialog.Title>
            <Dialog.Description>{'这是长内容。'.repeat(500)}</Dialog.Description>
            <Dialog.Close asChild>
              <Button>关闭对话框</Button>
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Alert.Root>
        <Alert.Trigger asChild>
          <Button>自定义长警告</Button>
        </Alert.Trigger>
        <Alert.Portal>
          <Alert.Overlay className="fixed inset-0 z-50 bg-black/35" />
          <Alert.Content className="work-dialog fixed top-1/2 left-1/2 z-50 w-[600px] -translate-1/2 p-4">
            <Alert.Title>长警告</Alert.Title>
            <Alert.Description>{'确认需要执行此操作。'.repeat(400)}</Alert.Description>
            <Alert.Cancel asChild>
              <Button>取消操作</Button>
            </Alert.Cancel>
          </Alert.Content>
        </Alert.Portal>
      </Alert.Root>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <Fixture />
  </TooltipProvider>,
);
