import { usePlugins, localPlugins, type ActionIntent, type BuildIntent } from '@/chat/plugins/client';
import { automationActions, type ActionGrant } from '@/chat/features/automations/lib/automation-actions';
import { SelectField } from '@/chat/ui/select';
import type { AutomationConfig } from '@/mygo';
import { PluginFields } from './plugin-fields';
import { BuildFields } from './build-fields';

export function PluginActionPicker({
  config,
  update,
  intent,
  source,
  grant,
  authorize,
}: {
  config: AutomationConfig;
  update: (change: Partial<AutomationConfig>) => void;
  intent: ActionIntent | undefined;
  source: BuildIntent['source'] | undefined;
  grant: ActionGrant | undefined;
  authorize: (grant?: ActionGrant) => void;
}) {
  const { snapshot } = usePlugins();
  if (!localPlugins()) return null;
  const plugin = config.surface === 'plugin';
  const standalone = plugin || config.surface === 'build';
  const choices = automationActions(snapshot).filter(
    (c) => !standalone || c.handler === 'worker.run' || c.handler === 'build.pipeline',
  );
  if (!choices.length && !config.pluginAction) return null;
  const selected = choices.find((c) => c.value === config.pluginAction && c.hash === config.pluginHash && !c.disabled);
  const unavailable = !!config.pluginAction && !selected;
  const label = standalone ? '插件动作' : '任务成功后执行';
  return (
    <div
      className={
        standalone ? 'grid min-w-0 content-start gap-3' : 'border-border/60 mt-3 grid min-h-0 shrink-0 gap-2 border-t pt-3'
      }
    >
      {(plugin || !standalone || choices.length > 1 || !selected) && (
        <>
          <div className="text-xs font-medium">{label}</div>
          <SelectField
            label={label}
            size="sm"
            className="max-w-full"
            value={unavailable ? 'unavailable' : (config.pluginAction ?? '')}
            placeholder="插件已变化或未授权，请重新选择"
            options={standalone ? choices : [{ value: '', label: '不执行插件动作' }, ...choices]}
            change={(value) => {
              const choice = choices.find((c) => c.value === value);
              authorize();
              update({
                ...(standalone && {
                  surface: choice?.handler === 'worker.run' ? 'plugin' : 'build',
                  agent: choice?.handler === 'worker.run' ? 'plugin' : 'build',
                }),
                pluginAction: value,
                pluginHash: choice?.hash ?? '',
                buildPlan: '',
                pluginPlan: '',
                ...((choice?.handler === 'build.pipeline' || choice?.handler === 'worker.run') && { retries: 0 }),
              });
            }}
          />
        </>
      )}
      {selected?.handler === 'worker.run' ? (
        <PluginFields
          key={selected.value + selected.hash}
          config={config}
          label={selected.label}
          initial={
            intent && intent.manifest.hash === selected.hash && intent.manifest.key + '/' + intent.item.id === selected.value
              ? intent.source.draft
              : undefined
          }
          grant={grant}
          authorize={authorize}
          update={update}
        />
      ) : selected?.handler === 'build.pipeline' ? (
        <BuildFields
          key={selected.value + selected.hash}
          config={config}
          source={source}
          grant={grant}
          authorize={authorize}
          update={update}
        />
      ) : (
        selected && (
          <p className="text-muted-foreground text-xs leading-5">
            {selected.handler === 'worklog.summarize'
              ? '使用本次任务的模型另做一次总结，汇总任务完成当日本机所有项目的工作。已手改的总结只生成新版预览。'
              : '将本次任务的名称、状态和最终结果摘录写入所选插件的独立存储。'}
          </p>
        )
      )}
      {unavailable && (
        <p role="alert" className="text-destructive text-xs">
          {standalone ? '请先启用并信任插件，再重新选择。' : '请重新选择插件动作或取消关联，原任务仍可运行。'}
        </p>
      )}
    </div>
  );
}
