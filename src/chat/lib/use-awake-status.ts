import { useEffect, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type AwakeStatus } from '@/mygo';
import { useShell } from '@/chat/store';

export const awakeChoices = [
  { mode: 'on', label: '开启', description: '始终防止此电脑进入睡眠状态' },
  { mode: 'auto', label: '智能体', description: '智能体工作时防止电脑进入睡眠状态' },
  { mode: 'off', label: '关闭', description: '允许系统正常进入睡眠状态' },
] as const;

export function useAwakeStatus() {
  const { actions } = useShell();
  const [state, setState] = useState<AwakeStatus>({ mode: 'off', active: false, screen: false, revision: -1 });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!isMyGo()) return;
    let live = true;
    const receive = (next: AwakeStatus) => {
      if (live) setState((old) => (old.revision > next.revision ? old : next));
    };
    const off = events.awakeChanged.on(receive);
    void AppService.getAwakeStatus().then(receive, () => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  const update = async (mode: string, screen = state.screen) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await AppService.setAwakeMode(mode, screen);
      setState((old) => (old.revision > next.revision ? old : next));
    } catch (error) {
      actions.notifyToast(error instanceof Error ? error.message : '无法设置防休眠模式');
    } finally {
      setBusy(false);
    }
  };
  return { ...state, available: state.revision >= 0, busy, update };
}
