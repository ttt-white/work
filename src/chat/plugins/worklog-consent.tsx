import { CalendarDays, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { PluginService, type PluginRef } from '../../mygo';
import { Button } from '../ui/button';
import { pluginError, refreshPlugins } from './client';

// The grant must be presented by Work, outside the untrusted iframe.
export function WorklogConsent({ scope, name }: { scope: PluginRef; name: string }) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  async function grant() {
    setBusy(true);
    fail('');
    try {
      await PluginService.grant(scope, 'worklog:manage', '', true);
      await refreshPlugins();
    } catch (e) {
      fail(pluginError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 overflow-auto p-5">
      <section className="m-auto max-w-md space-y-4 text-sm leading-6">
        <CalendarDays className="text-primary size-8" />
        <h2 className="text-lg font-semibold">允许「{name}」记录本机工作？</h2>
        <p className="text-muted-foreground break-all">{scope.key} · 仅限当前插件版本</p>
        <p>
          授权后涵盖本机所有项目及今后新增的项目。从现在开始记录工作台、编排和自动化的任务标题、状态、需求和最终结果摘录，不追溯历史。
        </p>
        <p className="text-muted-foreground">
          插件可以读写自己的既有日志。手动确认生成或配置自动化动作后，所选模型会收到当天任务摘录，不含手写补充、执行过程、代码及终端输出。
        </p>
        <p className="text-muted-foreground">
          在插件详情的「可访问」中可随时撤销。工作日志保存在应用本机数据目录，卸载后仍保留。
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <Button disabled={busy} onClick={() => void grant()}>
          <ShieldCheck />
          授权本机所有项目
        </Button>
      </section>
    </div>
  );
}
