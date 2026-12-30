import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '../../src/chat/ui/alert';
import { Button } from '../../src/chat/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../src/chat/ui/card';
import { Checkbox } from '../../src/chat/ui/checkbox';
import { EmptyDescription } from '../../src/chat/ui/empty';
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '../../src/chat/ui/field';
import { Input } from '../../src/chat/ui/input';
import { RadioGroup, RadioGroupItem, RadioGroupItemSlot } from '../../src/chat/ui/radio-group';
import { Slider } from '../../src/chat/ui/slider';
import { Switch } from '../../src/chat/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/chat/ui/tabs';
import { Textarea } from '../../src/chat/ui/textarea';
import './work-ui-host.css';

function FieldStates() {
  const [error, setError] = useState(true);
  return (
    <section aria-label="字段与反馈状态" className="flex w-full max-w-md min-w-0 flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="server-name">服务器名称</FieldLabel>
        <Input id="server-name" required defaultValue="work" aria-describedby="external-help" />
        <p id="external-help">用于识别当前主机。</p>
        <FieldDescription>填写便于识别的名称，保存后仍可修改。</FieldDescription>
        {error && (
          <FieldError
            errors={[undefined, {}, { message: '名称已被使用，请换一个名称。' }, { message: '名称已被使用，请换一个名称。' }]}
          />
        )}
      </Field>
      <Button variant="outline" onClick={() => setError(!error)}>
        {error ? '清除字段错误' : '显示字段错误'}
      </Button>
      <Field>
        <FieldLabel htmlFor="server-token">只读标识</FieldLabel>
        <Input id="server-token" readOnly value="work://host/preview" />
        <FieldDescription>此值可以选择和复制。</FieldDescription>
        <FieldError errors={[undefined, {}, { message: ' ' }]} />
      </Field>
      <Field>
        <FieldLabel htmlFor="server-notes">连接说明</FieldLabel>
        <Textarea id="server-notes" readOnly value="连接信息保留在当前设备。" />
        <FieldDescription>只读说明仍可通过键盘访问。</FieldDescription>
      </Field>
      <Field orientation="horizontal">
        <Checkbox id="server-trust" />
        <FieldContent>
          <FieldLabel htmlFor="server-trust">信任当前主机</FieldLabel>
          <FieldDescription>只对已核对指纹的主机启用。</FieldDescription>
        </FieldContent>
      </Field>
      <Field orientation="horizontal">
        <Switch id="server-notify" />
        <FieldContent>
          <FieldLabel htmlFor="server-notify">连接通知</FieldLabel>
          <FieldDescription>连接中断时显示通知。</FieldDescription>
        </FieldContent>
      </Field>
      <Card>
        <CardHeader>
          <CardTitle>work-preview-with-a-long-project-and-workspace-name</CardTitle>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>主机连接已中断</AlertTitle>
            <AlertDescription>
              请确认主机在线，再重新连接。work://preview/a-long-host-identifier-that-must-remain-readable
            </AlertDescription>
            <AlertAction>
              <Button variant="outline">重新连接主机</Button>
            </AlertAction>
          </Alert>
        </CardContent>
      </Card>
    </section>
  );
}

createRoot(document.getElementById('root')!).render(
  <main className="flex h-full flex-col items-start gap-6 overflow-auto p-4 sm:p-8">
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
    <FieldStates />
  </main>,
);
