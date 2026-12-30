import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button as HostButton } from '../../src/chat/ui/button';
import { Input as HostInput } from '../../src/chat/ui/input';
import { Textarea as HostTextarea } from '../../src/chat/ui/textarea';
import { SelectField as HostSelect } from '../../src/chat/ui/select';
import * as HostDialog from '../../src/chat/ui/dialog';
import * as HostPopover from '../../src/chat/ui/popover';
import * as HostSheet from '../../src/chat/ui/sheet';
import { Checkbox as HostCheckbox } from '../../src/chat/ui/checkbox';
import { Switch as HostSwitch } from '../../src/chat/ui/switch';
import { PageState as HostState } from '../../src/chat/ui/page-state';
import { TooltipProvider } from '../../src/chat/ui/tooltip';
import { Button as PluginButton } from '../../packages/plugin-sdk/ui/components/ui/button';
import { Input as PluginInput } from '../../packages/plugin-sdk/ui/components/ui/input';
import { Textarea as PluginTextarea } from '../../packages/plugin-sdk/ui/components/ui/textarea';
import { SelectField as PluginSelect } from '../../packages/plugin-sdk/ui/components/ui/select';
import * as PluginDialog from '../../packages/plugin-sdk/ui/components/ui/dialog';
import * as PluginPopover from '../../packages/plugin-sdk/ui/components/ui/popover';
import * as PluginSheet from '../../packages/plugin-sdk/ui/components/ui/sheet';
import { Checkbox as PluginCheckbox } from '../../packages/plugin-sdk/ui/components/ui/checkbox';
import { Switch as PluginSwitch } from '../../packages/plugin-sdk/ui/components/ui/switch';
import { PageState as PluginState } from '../../packages/plugin-sdk/ui/components/ui/page-state';

export function Kit({ plugin = false }: { plugin?: boolean }) {
  const Button = plugin ? PluginButton : HostButton;
  const Input = plugin ? PluginInput : HostInput;
  const Textarea = plugin ? PluginTextarea : HostTextarea;
  const SelectField = plugin ? PluginSelect : HostSelect;
  const D = plugin ? PluginDialog : HostDialog;
  const P = plugin ? PluginPopover : HostPopover;
  const S = plugin ? PluginSheet : HostSheet;
  const Checkbox = plugin ? PluginCheckbox : HostCheckbox;
  const Switch = plugin ? PluginSwitch : HostSwitch;
  const PageState = plugin ? PluginState : HostState;
  const [choice, setChoice] = useState('one');
  const [keys, setKeys] = useState(0);
  const [draft, setDraft] = useState('未保存的中文草稿');
  const options = [
    { value: 'one', label: '选项一' },
    { value: 'two', label: '选项二' },
  ];
  return (
    <TooltipProvider>
      <section aria-label="组件样板" className="flex min-w-0 flex-col gap-4 p-4 text-sm">
        <h1 className="text-base font-semibold">{plugin ? '插件 iframe' : 'Work 宿主'}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button data-testid="default-button">主要操作</Button>
          <Button variant="outline">次要操作</Button>
          <Button variant="ghost" size="toolbar" data-testid="toolbar-button">
            工具栏
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="添加">
            <Plus data-icon="inline-start" />
          </Button>
          <Button disabled>不可用</Button>
        </div>
        <Input
          aria-label="名称"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setKeys((n) => n + 1);
          }}
        />
        <Input aria-label="紧凑输入" density="compact" placeholder="搜索内容" />
        <Input aria-label="无效输入" aria-invalid placeholder="请填写项目名称" />
        <Textarea aria-label="说明" defaultValue="说明文字与输入法候选不会意外提交。" />
        <SelectField label="范围" value={choice} change={setChoice} options={options} />
        <output aria-label="键盘事件">{keys}</output>
        <div className="flex items-center gap-4">
          <Checkbox aria-label="启用选项" />
          <Switch aria-label="启用通知" />
        </div>
        <div className="flex gap-2">
          <P.Popover>
            <P.PopoverTrigger asChild>
              <Button variant="outline">打开浮层</Button>
            </P.PopoverTrigger>
            <P.PopoverContent aria-label="编辑浮层" className="w-72 p-3">
              <Input aria-label="浮层输入" />
            </P.PopoverContent>
          </P.Popover>
          <S.Sheet>
            <S.SheetTrigger asChild>
              <Button variant="outline">打开抽屉</Button>
            </S.SheetTrigger>
            <S.SheetContent>
              <S.SheetHeader>
                <S.SheetTitle>编辑抽屉</S.SheetTitle>
                <S.SheetDescription>中文输入期间保留抽屉与草稿。</S.SheetDescription>
              </S.SheetHeader>
              <Input aria-label="抽屉输入" />
            </S.SheetContent>
          </S.Sheet>
          <D.Dialog>
            <D.DialogTrigger asChild>
              <Button variant="outline">打开对话框</Button>
            </D.DialogTrigger>
            <D.DialogContent>
              <D.DialogHeader>
                <D.DialogTitle>编辑项目</D.DialogTitle>
                <D.DialogDescription>嵌套选择器保持正确的焦点与层级。</D.DialogDescription>
              </D.DialogHeader>
              <Input aria-label="对话框名称" />
              <SelectField label="对话框范围" value={choice} change={setChoice} options={options} />
            </D.DialogContent>
          </D.Dialog>
        </div>
        <PageState compact title="暂无运行记录" description="触发任务后，运行记录将显示在这里。" />
        <PageState compact state="loading" title="正在加载内容…" />
        <PageState state="error" title="连接暂时中断" description="恢复连接后可重试，当前草稿仍会保留。">
          <Button variant="outline" size="sm">
            重试
          </Button>
        </PageState>
        <a href="#help">键盘帮助</a>
      </section>
    </TooltipProvider>
  );
}
