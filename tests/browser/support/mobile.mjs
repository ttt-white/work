import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function fixture(t) {
  await access(join(process.env.WORK_MOBILE_TEST_SITE || 'build/mobile/site', 'index.html'));
  const dir = await mkdtemp(join(tmpdir(), 'work-mobile-browser-'));
  const read = async (name) => {
    for (let n = 0; n < 900; n++) {
      try {
        return await readFile(join(dir, name), 'utf8');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      if (child.exitCode !== null) throw new Error('test host stopped ' + log);
      await pause(60);
    }
    throw new Error('timeout waiting for ' + name + ' ' + log);
  };
  const write = async (name, data) => {
    await writeFile(join(dir, name + '.tmp'), data, { mode: 0o600 });
    await rename(join(dir, name + '.tmp'), join(dir, name));
  };
  // Accept a previously compiled fixture for release compatibility checks.
  const binary = process.env.WORK_MOBILE_HOST_BINARY;
  const nativeWindow = binary && process.env.WORK_MOBILE_NATIVE_WINDOW === '1';
  const child = spawn(
    binary || 'go',
    binary
      ? [nativeWindow ? '-test.run=^TestMobileNativeDesktop$' : '-test.run=^TestMobileBrowser$', '-test.timeout=6m']
      : ['test', '-timeout', '6m', '-run', '^TestMobileBrowser$', '-count=1', './internal/backend'],
    {
      ...(binary ? { cwd: 'internal/backend' } : {}),
      env: { ...process.env, WORK_MOBILE_BROWSER_FIXTURE: dir },
    },
  );
  let log = '';
  child.stdout.on('data', (data) => {
    log += data;
  });
  child.stderr.on('data', (data) => {
    log += data;
  });
  const exit = once(child, 'exit');
  const act = async (action) => {
    await rm(join(dir, 'result'), { force: true });
    await write('action', action);
    return read('result');
  };
  t.after(async () => {
    try {
      if (child.exitCode === null) await write('action', 'quit');
      const [code] = await exit;
      assert.equal(code, 0, log);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  return { url: await read('url'), read, write, act };
}
