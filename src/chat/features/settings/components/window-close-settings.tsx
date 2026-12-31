import { useEffect, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type WindowCloseSettings as CloseSettings } from '@/mygo';
import { useShell } from '@/chat/store';
import { isRemote } from '../../../shared/lib/remote-window';
import { SelectField } from '@/chat/ui/select';
import { SettingsCard, SettingsRow } from './settings-layout';

export function WindowCloseSettings() {
  const { actions } = useShell();
  const [settings, setSettings] = useState<CloseSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!isMyGo() || isRemote) return;
    let live = true;
    const receive = (next: CloseSettings) => {
      if (live && (next.mode === 'quit' || next.mode === 'background')) {
        setSettings((old) => (old && old.revision > next.revision ? old : next));
      }
    };
    const off = events.windowCloseChanged.on(receive);
    void AppService.getWindowCloseSettings().then(receive, () => {
      if (live) setError(true);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  if (!isMyGo() || isRemote) return null;
  const save = async (mode: string) => {
    if (busy || mode === settings?.mode) return;
    setBusy(true);
    try {
      const next = await AppService.setWindowCloseMode(mode);
      setSettings((old) => (old && old.revision > next.revision ? old : next));
    } catch (error) {
      actions.notifyToast(error instanceof Error ? error.message : '无法保存窗口关闭设置');
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsCard title="窗口关闭">
      <SettingsRow
        title="关闭窗口时"
        description={
          error
            ? '无法读取窗口关闭设置，请重新打开设置重试。'
            : settings?.mode === 'background'
              ? '隐藏窗口并继续执行任务，可通过 Dock 或系统托盘重新打开。'
              : '退出 Work；存在执行中的任务时，会再次确认。'
        }
        control={
          <SelectField
            label="关闭窗口时"
            value={settings?.mode ?? 'quit'}
            disabled={!settings || busy}
            size="sm"
            density="compact"
            className="w-auto"
            options={{ quit: '直接退出', background: '后台运行' }}
            change={(mode) => void save(mode)}
          />
        }
      />
    </SettingsCard>
  );
}
