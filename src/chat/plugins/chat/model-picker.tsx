import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AGENT_ORDER } from '../../data';
import { AgentLaunchPicker, type LaunchOptions } from '../../features/automations/components/agent-picker';
import { projectAnchor } from '../panels/use-plugin-projects';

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
  const pending = useRef<Picker | null>(null);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const hide = () => {
      if (!visible || document.hidden) {
        request.current?.abort();
        pending.current?.finish(true);
      }
    };
    hide();
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [visible]);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      pending.current?.finish(true);
    },
    [],
  );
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
          const current = pending.current;
          if (current?.finish !== next.finish) return;
          pending.current = null;
          show(null);
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          const { agent, model, effort } = current.choice;
          resolve(cancelled || !current.changed || signal.aborted ? null : { agent, model, ...(effort && { effort }) });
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
  // Own the request before fetching the catalog: the page can be hidden and
  // restored, or a plugin can cancel, while the native call is still pending.
  const pickModel = useCallback(
    async (node: HTMLElement, params: unknown, controller: AbortController, load: () => Promise<unknown>, check: () => void) => {
      if (request.current && !request.current.signal.aborted) throw new Error('请先关闭已打开的模型选择器');
      const ensureLive = () => {
        if (
          controller.signal.aborted ||
          document.hidden ||
          !node.isConnected ||
          node.closest('[inert]') ||
          !node.getClientRects().length
        )
          throw new Error('模型选择已取消，请重新打开');
        check();
      };
      request.current = controller;
      try {
        ensureLive();
        const models = await load();
        ensureLive();
        if (!Array.isArray(models)) throw new Error('模型列表已失效，请重新打开插件');
        const result = await chooseModel(node, params, models, controller.signal);
        ensureLive();
        if (!result) return null;
        // Selection can outlive a grant, a running Worker or the selected model.
        // Re-read through this instance's host channel before handing it back.
        const current = await load();
        ensureLive();
        if (!Array.isArray(current) || !current.some((m) => m.agent === result.agent && m.model === result.model))
          throw new Error('所选模型已不可用，请重新选择');
        return result;
      } finally {
        if (request.current === controller) request.current = null;
      }
    },
    [chooseModel],
  );
  return {
    chooseModel,
    pickModel,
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
            const current = pending.current;
            if (current?.finish !== picker.finish) return;
            const choice = { ...current.choice, ...patch };
            if (!choice.model) {
              const model =
                picker.models.find((m) => m.agent === choice.agent && m.default) ??
                picker.models.find((m) => m.agent === choice.agent);
              if (!model) return;
              choice.model = model.model;
            }
            // Enter can close the picker in the same event as this update.
            const next = { ...current, choice, changed: true };
            pending.current = next;
            show(next);
          }}
        />
      ) : null,
  };
}
