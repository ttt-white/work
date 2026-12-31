import { SettingsCard, SettingsRow, SettingsToggle } from './settings-layout';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { Button } from '@/chat/ui/button';
import { AppService, events } from '@/mygo';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';

const read = (signal: AbortSignal) => AppService.appUpdateStatus.with({ signal })();

export function AppUpdateSettings() {
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const { value: status, error, loading } = useScopedRead(true, read, revision, 'local-app');
  useEffect(() => events.appUpdateChanged.on(() => refresh((value) => value + 1)), []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await action();
      refresh((value) => value + 1);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  const lastCheck = status?.lastCheck
    ? '上次检查 ' + new Date(status.lastCheck).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
    : '尚未检查更新';
  return (
    <SettingsCard
      title="Work 更新"
      action={
        <Button asChild variant="link" size="inline">
          <a href="https://github.com/ttt-white/work/releases" target="_blank" rel="noreferrer">
            更新日志
            <ArrowUpRight />
          </a>
        </Button>
      }
    >
      {status ? (
        <>
          <SettingsRow
            title={'当前版本 ' + status.version}
            description={
              !status.enabled
                ? '当前安装无法自行更新，请从发布页或原安装渠道获取新版本。'
                : status.availableVersion
                  ? '新版本 ' + status.availableVersion + ' 可用'
                  : lastCheck
            }
            control={
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(() => AppService.checkForAppUpdates())}>
                <RefreshCw className={busy ? 'animate-spin' : ''} />
                检查更新
              </Button>
            }
          />
          {status.enabled && (
            <>
              <SettingsRow
                title="自动检查 Work 更新"
                description="启动后检查一次，运行期间每天检查一次。"
                control={
                  <SettingsToggle
                    label="自动检查 Work 更新"
                    checked={status.automaticChecks}
                    disabled={busy || loading}
                    onChange={(value) => void run(() => AppService.setAppUpdateChecks(value))}
                  />
                }
              />
              <SettingsRow
                title="自动下载并安装"
                description="在后台下载并验证签名，下次启动时使用新版本。"
                control={
                  <SettingsToggle
                    label="自动下载并安装"
                    checked={status.automaticChecks && status.automaticDownloads}
                    disabled={!status.automaticChecks || busy || loading}
                    onChange={(value) => void run(() => AppService.setAppUpdateDownloads(value))}
                  />
                }
              />
            </>
          )}
        </>
      ) : (
        !error && <SettingsRow title="正在读取版本信息…" />
      )}
      {(error || failure) && (
        <div className="text-destructive flex items-center justify-between gap-2 px-3 py-2 text-xs" role="alert">
          {error || failure}
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setFailure('');
              refresh((value) => value + 1);
            }}
          >
            重新读取
          </Button>
        </div>
      )}
    </SettingsCard>
  );
}
