import { createRoot } from 'react-dom/client';
import { Button } from '../../src/chat/ui/button';
import { Checkbox } from '../../src/chat/ui/checkbox';
import { EmptyDescription } from '../../src/chat/ui/empty';
import { FieldDescription } from '../../src/chat/ui/field';
import { RadioGroup, RadioGroupItem, RadioGroupItemSlot } from '../../src/chat/ui/radio-group';
import { Slider } from '../../src/chat/ui/slider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/chat/ui/tabs';
import './work-ui-host.css';

createRoot(document.getElementById('root')!).render(
  <main className="flex h-full flex-col items-start gap-6 overflow-auto p-8">
    <Tabs defaultValue="general">
      <TabsList aria-label="设置分类">
        <TabsTrigger value="general">通用</TabsTrigger>
        <TabsTrigger value="editor">编辑器</TabsTrigger>
      </TabsList>
      <TabsContent value="general">常规设置</TabsContent>
      <TabsContent value="editor">编辑器设置</TabsContent>
    </Tabs>
    <RadioGroup aria-label="外观" defaultValue="system" layout="inline" orientation="horizontal">
      <RadioGroupItem value="system" aria-label="跟随系统" />
      <RadioGroupItem value="light" aria-label="浅色" />
      <RadioGroupItemSlot value="dark">
        <Button variant="plain" className="rounded-lg p-2">
          深色
        </Button>
      </RadioGroupItemSlot>
    </RadioGroup>
    <Checkbox aria-label="启用选项" />
    <Slider defaultValue={[50]} thumbLabels={['缩放']} className="max-w-xs" />
    <Button>
      <span aria-hidden data-contrast-foreground className="size-2 bg-current" />
      保存更改
    </Button>
    <Button variant="destructive">
      <span aria-hidden data-contrast-foreground className="size-2 bg-current" />
      删除项目
    </Button>
    <FieldDescription>
      <a href="#field" className="inline-flex items-center gap-2">
        <span aria-hidden data-contrast-background className="size-2" />
        <span aria-hidden data-contrast-foreground className="size-2 bg-current" />
        了解字段说明
      </a>
    </FieldDescription>
    <EmptyDescription>
      <a href="#empty" className="inline-flex items-center gap-2">
        <span aria-hidden data-contrast-background className="size-2" />
        <span aria-hidden data-contrast-foreground className="size-2 bg-current" />
        了解空状态
      </a>
    </EmptyDescription>
  </main>,
);
