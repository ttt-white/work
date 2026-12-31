import { useState } from 'react';
import { PluginService, type PluginVMStatus } from '../../../mygo';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { pluginError } from '../client';

const states: Record<string, string> = {
  missing: '未创建',
  running: '正在运行',
  suspended: '已挂起',
  stopped: '已停止',
  unknown: '状态未确定，请稍后刷新或在 Multipass 中检查',
};

type Props = { plugin: string; hash: string; id: string; disabled: boolean };

export function VMRecipeButton({ plugin, hash, id, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [vm, setVM] = useState<PluginVMStatus>();
  const [error, setError] = useState('');
  if (disabled && open) setOpen(false);
  const spec = vm?.recipe;
  const action = vm?.state === 'missing' ? 'launch' : vm?.state === 'running' ? 'stop' : 'start';
  async function run(op: 'status' | 'launch' | 'start' | 'stop') {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      const status = await PluginService.manageVMRecipe(plugin, hash, id, op);
      setVM(status);
      setError(status.problem);
    } catch (e) {
      setError(pluginError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          void run('status');
        }}
      >
        查看配方
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md" data-vm-recipe={id}>
          <DialogHeader>
            <DialogTitle>本机虚拟机</DialogTitle>
            <DialogDescription>
              由 Multipass 在本机创建。首次启动可能联网下载镜像。关闭窗口、停用或卸载插件不会停止或删除虚拟机。
            </DialogDescription>
          </DialogHeader>
          {spec && (
            <p className="text-sm">
              Ubuntu {spec.image} · {spec.cpus} 核 · {spec.memoryGiB} GiB 内存 · {spec.diskGiB} GiB 磁盘
            </p>
          )}
          <div className="text-muted-foreground text-sm" role="status">
            {busy ? '正在等待 Multipass 响应…' : vm && states[vm.state]}
            {vm?.name && <p className="mt-1 font-mono break-all select-text">{vm.name}</p>}
            {vm?.state === 'running' && !busy && <p className="mt-2 select-text">进入实例：multipass shell {vm.name}</p>}
          </div>
          {error && <p role="alert" className="text-destructive text-sm wrap-anywhere">{error}</p>}
          <DialogFooter>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('status')}>
              刷新状态
            </Button>
            {vm?.state && vm.state !== 'unknown' && !error && (
              <Button size="sm" disabled={busy} onClick={() => void run(action)}>
                {action === 'launch' ? '创建并启动' : action === 'stop' ? '停止虚拟机' : '启动虚拟机'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
