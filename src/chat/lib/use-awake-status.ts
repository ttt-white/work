import { useEffect, useEffectEvent, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type AwakeStatus } from '@/mygo';
import { useShell } from '@/chat/store';

export const awakeChoices = [
  { mode: 'on', label: '开启', description: '始终防止此电脑进入睡眠状态' },
  { mode: 'auto', label: '智能体', description: '智能体工作时防止电脑进入睡眠状态' },
  { mode: 'off', label: '关闭', description: '允许系统正常进入睡眠状态' },
] as const;

function lidDescription(state: AwakeStatus) {
  if (state.lidError) return state.lidError;
  if (state.lidPending) return state.lidEnabled ? '正在申请授权或调整休眠设置…' : '正在恢复休眠设置…';
  if (state.mode === 'off') return '请先选择“开启”或“智能体”';
  if (!state.lidEnabled) return '需管理员授权，仅本次运行有效';
  if (state.lidActive) return '已生效，请注意电量和散热';
  return '等待智能体开始工作';
}

export function useAwakeStatus() {
  const { actions } = useShell();
  const [state, setState] = useState<AwakeStatus>({
    mode: 'off',
    active: false,
    screen: false,
    revision: -1,
    lidSupported: false,
    lidEnabled: false,
    lidActive: false,
    lidPending: false,
    lidError: '',
  });
  const [busy, setBusy] = useState(false);
  const notifyError = useEffectEvent((next: AwakeStatus) => {
    if (next.revision > state.revision && next.lidError && next.lidError !== state.lidError) actions.notifyToast(next.lidError);
  });
  useEffect(() => {
    if (!isMyGo()) return;
    let live = true;
    const receive = (next: AwakeStatus) => {
      if (live) setState((old) => (old.revision > next.revision ? old : next));
    };
    const off = events.awakeChanged.on((next) => {
      notifyError(next);
      receive(next);
    });
    void AppService.getAwakeStatus().then(receive, () => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  const save = async (change: () => Promise<AwakeStatus>) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await change();
      setState((old) => (old.revision > next.revision ? old : next));
    } catch (error) {
      actions.notifyToast(error instanceof Error ? error.message : '无法设置防休眠模式');
    } finally {
      setBusy(false);
    }
  };
  const update = (mode: string, screen = state.screen) => save(() => AppService.setAwakeMode(mode, screen));
  const lid = state.lidSupported && {
    label: '合盖保持联网',
    description: lidDescription(state),
    settingsDescription:
      state.lidError || state.lidPending || state.lidEnabled
        ? lidDescription(state)
        : '需管理员授权。防休眠生效时，合盖后 Mac 会继续运行。请保持通风，退出 Work 时会恢复原设置。',
    checked: state.lidEnabled,
    disabled: busy || state.mode === 'off' || state.lidPending,
    onChange: (enabled: boolean) => void save(() => AppService.setAwakeLid(enabled)),
  };
  return { ...state, available: state.revision >= 0, busy, update, lid };
}
