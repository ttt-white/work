import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AGENT_ORDER } from '../data';
import { AgentLaunchPicker, type LaunchOptions } from '../components/automations/agent-picker';
import { projectAnchor } from './use-plugin-projects';

type Choice = { agent: string; model: string; effort?: string; default?: boolean };
type Picker = {
  anchor: { current: { getBoundingClientRect(): DOMRect } };
  models: Choice[];
  choice: LaunchOptions;
  changed: boolean;
  finish: (cancel?: boolean) => void;
};

export function usePluginModelPicker(visible: boolean) {
  const [picker, show] = useState<Picker | null>(null);
  const [, redraw] = useState(0);
  const pending = useRef<Picker | null>(null);
  useLayoutEffect(() => {
    const hide = () => {
      if (!visible || document.hidden) pending.current?.finish(true);
    };
    hide();
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [visible]);
  useLayoutEffect(() => () => pending.current?.finish(true), []);
  const chooseModel = useCallback((frame: HTMLElement, params: unknown, models: Choice[], signal: AbortSignal) => {
    if (pending.current) throw new Error('请先关闭已打开的模型选择器');
    const rect = (params as { anchor?: DOMRectInit } | null)?.anchor;
    const anchor =
      frame instanceof HTMLIFrameElement
        ? projectAnchor(frame, params)
        : rect === undefined
          ? frame
          : rect &&
              [rect.x, rect.y, rect.width, rect.height].every((v) => typeof v === 'number' && Number.isFinite(v)) &&
              rect.width! > 0 &&
              rect.height! > 0
            ? { getBoundingClientRect: () => new DOMRect(rect.x, rect.y, rect.width, rect.height) }
            : undefined;
    if (!anchor) throw new Error('模型选择按钮的位置无效，请重新打开面板');
    const input = (params ?? {}) as Partial<Choice>;
    const allowed = models.filter((m) => AGENT_ORDER.some((a) => a === m.agent));
    const selected = allowed.find((m) => m.agent === input.agent && m.model === input.model) ?? allowed[0];
    if (!selected) throw new Error('暂无可用模型，请在 Work 中配置并登录智能体');
    if (signal.aborted || document.hidden || !frame.isConnected) return Promise.resolve(null);
    return new Promise<Choice | null>((resolve) => {
      const cancel = () => next.finish(true);
      const timer = window.setTimeout(cancel, 270000);
      const next: Picker = {
        anchor: { current: anchor },
        models: allowed,
        changed: false,
        choice: {
          agent: selected.agent,
          model: selected.model,
          effort: typeof input.effort === 'string' ? input.effort : '',
          fast: false,
          surface: 'chat',
          allowEdits: false,
          extraAgentArgs: '',
        },
        finish(cancelled = false) {
          if (pending.current !== next) return;
          pending.current = null;
          show(null);
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          const { agent, model, effort } = next.choice;
          resolve(cancelled || !next.changed || signal.aborted ? null : { agent, model, ...(effort && { effort }) });
          // Restore the original iframe button's focus after the host menu unmounts.
          if (!cancelled && frame.isConnected)
            requestAnimationFrame(() => {
              if (frame.getClientRects().length) frame.focus();
            });
        },
      };
      pending.current = next;
      signal.addEventListener('abort', cancel, { once: true });
      show(next);
    });
  }, []);
  return {
    chooseModel,
    modelPicker:
      visible && picker ? (
        <AgentLaunchPicker
          c={picker.choice}
          chatOnly
          hidePermissions
          hideFastMode
          allowedModels={picker.models}
          external={{ anchor: picker.anchor, close: () => picker.finish() }}
          update={(patch) => {
            if (pending.current !== picker) return;
            const choice = { ...picker.choice, ...patch };
            if (!choice.model) {
              const model =
                picker.models.find((m) => m.agent === choice.agent && m.default) ??
                picker.models.find((m) => m.agent === choice.agent);
              if (!model) return;
              choice.model = model.model;
            }
            picker.choice = choice;
            picker.changed = true;
            redraw((n) => n + 1);
          }}
        />
      ) : null,
  };
}
