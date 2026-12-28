import { usePlugins, localPlugins } from '@/chat/plugins/client';
import { activePlugins, featureEnabled } from '@/chat/plugins/model';
import { SelectField } from '@/chat/ui/select';
import type { AutomationConfig } from '@/mygo';

export function PluginActionPicker({
  config,
  update,
}: {
  config: AutomationConfig;
  update: (change: Partial<AutomationConfig>) => void;
}) {
  const { snapshot } = usePlugins();
  if (!localPlugins()) return null;
  const choices = activePlugins(snapshot).flatMap((install) => {
    const {
      current: { manifest },
      worklogSince,
    } = install;
    return manifest.items
      .filter((c) => c.kind === 'automationActions' && featureEnabled(install, c.kind, c.id))
      .map((c) => {
        const needsConsent = c.action === 'worklog.summarize' && !worklogSince;
        return {
          value: manifest.key + '/' + c.id,
          label: manifest.name + ' · ' + c.title + (needsConsent ? '（请先授权）' : ''),
          hash: manifest.hash,
          handler: c.action,
          disabled: needsConsent,
        };
      });
  });
  if (!choices.length && !config.pluginAction) return null;
  const selected = choices.find((c) => c.value === config.pluginAction && c.hash === config.pluginHash && !c.disabled);
  const unavailable = !!config.pluginAction && !selected;
  return (
    <div className="border-border/60 mt-4 space-y-1.5 border-t pt-3">
      <div className="text-xs font-medium">任务成功后执行</div>
      <SelectField
        label="任务成功后执行"
        size="sm"
        className="max-w-full"
        value={unavailable ? 'unavailable' : (config.pluginAction ?? '')}
        placeholder="插件已变化或未授权，请重新选择"
        options={[{ value: '', label: '不执行插件动作' }, ...choices]}
        change={(value) => update({ pluginAction: value, pluginHash: choices.find((c) => c.value === value)?.hash ?? '' })}
      />
      {selected && (
        <p className="text-muted-foreground text-xs leading-5">
          {selected.handler === 'worklog.summarize'
            ? '使用本次任务的模型另做一次总结，汇总任务完成当日本机所有项目的工作。已手改的总结只生成新版预览。'
            : '将本次任务的名称、状态和最终结果摘录写入所选插件的独立存储。'}
        </p>
      )}
      {unavailable && (
        <p role="alert" className="text-destructive text-xs">
          请重新选择插件动作或取消关联，原任务仍可运行。
        </p>
      )}
    </div>
  );
}
