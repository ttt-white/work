// Native plugins run only after a per-content full trust decision. This is
// process separation and lifecycle management, not a Node security sandbox.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { format } from 'node:util';

/*__HOST__*/

const write = process.stdout.write.bind(process.stdout);
const send = (message) => write(JSON.stringify(message) + '\n');
const log = (...args) => send({ type: 'log', message: format(...args).slice(0, 2048) });
for (const key of ['log', 'info', 'warn', 'error', 'debug']) console[key] = log;
const pending = new Map(),
  commands = new Map(),
  events = new Map(),
  hooks = new Map(),
  panels = new Map();
const actions = new Map();
const invocation = new AsyncLocalStorage();
const connection = new AsyncLocalStorage();
const serviceDrain = new Set();
const serviceStatus = new Set();
let serviceProtocol;
let deactivator;
const requests = new Map();
// Copilot restores up to 120 history shards with Promise.all. Keep the native
// host concurrency limit and leave capacity for other requests during restore.
const reads = [];
let reading = 0;
async function storageRead(key) {
  if (reading >= 8) await new Promise((resolve) => reads.push(resolve));
  reading++;
  try {
    return (await call('storage.get', { key })).value;
  } finally {
    reading--;
    reads.shift()?.();
  }
}
let index = 0;
function call(method, params = {}, options = {}) {
  const id = ++index;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new Error('cancelled'));
    const timer = setTimeout(() => {
      send({ type: 'cancel-host', id });
      finish({ error: 'timeout', name: 'TimeoutError' });
    }, 145_000);
    const abort = () => {
      send({ type: 'cancel-host', id });
      finish({ error: 'cancelled' });
    };
    const finish = (reply) => {
      clearTimeout(timer);
      pending.delete(id);
      options.signal?.removeEventListener('abort', abort);
      if (reply.error) reject(Object.assign(new Error(reply.error), { name: reply.name ?? 'Error' }));
      else resolve(reply.value);
    };
    pending.set(id, finish);
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      send({ type: 'host', id, method, params, invocation: invocation.getStore(), connection: connection.getStore() });
    } catch (e) {
      finish({ error: e.message });
    }
  });
}
function subscribe(table, key, listener) {
  const set = table.get(key) ?? new Set();
  set.add(listener);
  table.set(key, set);
  return { dispose: () => set.delete(listener) };
}
function register(table, key, handler) {
  table.set(key, handler);
  return {
    dispose: () => {
      if (table.get(key) === handler) table.delete(key);
    },
  };
}
const on = (name, f) => subscribe(events, name, f);
const emit = async (name, payload) => {
  for (const fn of events.get(name) ?? []) await fn(payload);
};
const data = (area) => ({
  async get(key) {
    if (area === 'storage') return storageRead(key);
    const { settings } = await call('settings.get');
    return key === undefined ? settings : settings[key];
  },
  async set(key, value) {
    await call(area + '.set', { key, value });
  },
  onDidChange: (fn) => on(area + '.changed', fn),
});
async function handle(method, p, signal) {
  switch (method) {
    case 'activate': {
      const work = Object.freeze({
        api: Object.freeze(/*__API__*/),
        ...(p.service && {
          service: Object.freeze({
            ...p.service,
            onDrain: (fn) => {
              serviceDrain.add(fn);
              return { dispose: () => serviceDrain.delete(fn) };
            },
            status: (fn) => {
              serviceStatus.add(fn);
              return { dispose: () => serviceStatus.delete(fn) };
            },
          }),
        }),
        grantedCapabilities: Object.freeze(p.capabilities),
        log,
        host: createPluginHost((method) => p.methods.includes(method), call),
        commands: { register: (name, fn) => register(commands, name, fn) },
        events: { on },
        hooks: { on: (name, fn) => subscribe(hooks, name, fn) },
        panels: {
          handle: (name, fn) => register(panels, name, fn),
          post: (event, payload, options) => send({ type: 'post', params: { event, payload, panel: options?.panel } }),
        },
        ...(p.automationAction && {
          [p.legacyBuild ? 'builds' : 'automations']: {
            handle: (id, fn) => register(actions, id, fn),
          },
        }),
        storage: {
          ...data('storage'),
          ...(p.methods.includes('storage.compareAndSet') && {
            compareAndSet: async (key, expected, value) => (await call('storage.compareAndSet', { key, expected, value })).ok,
          }),
          delete: async (key) => {
            await call('storage.delete', { key });
          },
          keys: async () => (await call('storage.keys')).keys,
        },
        settings: data('settings'),
      });
      const mod = await import(pathToFileURL(resolve(p.entry)).href);
      const activate = mod.activate ?? mod.default?.activate ?? mod.default;
      if (typeof activate !== 'function') throw new Error('缺少 activate(work)');
      deactivator = await activate(work);
      serviceProtocol = p.service?.protocol;
      return [...commands.keys()];
    }
    case 'service.handshake':
      return { protocol: serviceProtocol, ready: serviceProtocol !== undefined && serviceProtocol === p?.protocol };
    case 'service.drain': {
      for (const fn of serviceDrain) await fn(p?.reason ?? 'stop');
      return { draining: true };
    }
    case 'service.status': {
      let active = 0;
      for (const fn of serviceStatus) {
        const v = await fn();
        active += Math.max(0, Number(v?.active ?? 0));
      }
      return { active };
    }
    case 'automation.request': {
      const fn = actions.get(p.action);
      if (!fn) throw new Error('未注册自动化动作');
      return fn(p.input, { signal });
    }
    case 'command.invoke': {
      const run = commands.get(p.commandId);
      if (!run) throw new Error('命令未注册');
      return invocation.run(p.invocation, () => run(p.args, { signal }));
    }
    case 'event.deliver':
      return emit(p.event, p.payload);
    case 'panel.request': {
      const fn = panels.get(p.name);
      if (!fn) throw new Error('面板请求未注册');
      return connection.run(p.connection, async () => ({
        output: await fn(p.input, { panel: { ...p.panel, windowId: p.windowId }, signal }),
      }));
    }
    case 'hook.run': {
      let payload = p.payload;
      const marker = Symbol();
      for (const fn of hooks.get(p.event) ?? []) {
        const value = await fn(payload, (next) => ({ [marker]: true, payload: next ?? payload }));
        if (value?.[marker]) payload = value.payload;
        else if (value != null) return { decision: 'result', result: value };
      }
      return { decision: 'continue', payload };
    }
    default:
      throw new Error('unknown_method');
  }
}
createInterface({ input: process.stdin })
  .on('line', async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
      if (msg.type === 'answer') {
        pending.get(msg.id)?.(msg);
        return;
      }
      if (msg.type === 'cancel') {
        requests.get(msg.id)?.abort();
        return;
      }
      const ctrl = new AbortController();
      requests.set(msg.id, ctrl);
      try {
        send({ type: 'reply', id: msg.id, value: await handle(msg.method, msg.params, ctrl.signal) });
      } finally {
        requests.delete(msg.id);
      }
    } catch (error) {
      send({ type: 'reply', id: msg?.id, error: String(error?.message ?? error).slice(0, 2048) });
    }
  })
  .on('close', async () => {
    for (const request of requests.values()) request.abort();
    if (typeof deactivator === 'function') {
      try {
        await deactivator();
      } catch {}
    }
    process.exit();
  });
