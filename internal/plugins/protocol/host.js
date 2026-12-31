export function createPluginHost(has, dispatch, extras = {}) {
  const active = new Set();
  const describe = (method) => {
    const available = typeof method === 'string' && has(method);
    return { method, available, reason: available ? null : 'UNAVAILABLE' };
  };
  const request = async (input, options = {}) => {
    const { id, method, params } = input ?? {};
    const fail = (code, message) => ({ id, ok: false, error: { code, message } });
    if (typeof id !== 'string' || !id || id.length > 128 || typeof method !== 'string' || !method || method.length > 128)
      return fail('INVALID_REQUEST', '请求标识或方法名无效');
    if (options.signal?.aborted) return fail('CANCELLED', '请求已取消');
    if (!has(method)) return fail('UNAVAILABLE', '当前入口无法使用该方法');
    if (active.has(id)) return fail('DUPLICATE', '请求正在执行');
    if (active.size >= 32) return fail('BUSY', '请求过多，请稍后重试');
    active.add(id);
    try {
      const value = await dispatch(method, params, options);
      if (options.signal?.aborted) return fail('CANCELLED', '请求已取消');
      return { id, ok: true, result: value === undefined ? null : value };
    } catch (error) {
      if (options.signal?.aborted || error?.name === 'AbortError') return fail('CANCELLED', '请求已取消');
      if (error?.name === 'TimeoutError') return fail('TIMEOUT', '请求超时');
      return fail('FAILED', String(error?.message ?? error).slice(0, 2048));
    } finally {
      active.delete(id);
    }
  };
  return Object.freeze(
    Object.defineProperties({ has, describe, request, call: dispatch }, Object.getOwnPropertyDescriptors(extras)),
  );
}
