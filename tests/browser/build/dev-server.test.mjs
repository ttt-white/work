import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createServer, resolveConfig } from 'vite';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

test('Vite isolates development React from servers started after production preview', async (t) => {
  const original = process.env.NODE_ENV;
  t.after(() => {
    if (original === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original;
  });
  // Both servers use serve mode, even when preview() has set NODE_ENV to production.
  process.env.NODE_ENV = 'development';
  const dev = await resolveConfig({}, 'serve');
  process.env.NODE_ENV = 'production';
  const production = await resolveConfig({}, 'serve');
  assert.notEqual(dev.cacheDir, production.cacheDir);
});

function stagedWorkspace() {
  const call = window.mygo.callWith;
  window.mygo.callWith = async (method, args, ...rest) => {
    if (method === 'AppService.GenerateCommitMessage') {
      window.generated = args;
      return 'docs: 更新示例文件';
    }
    const result = await call(method, args, ...rest);
    if (['AppService.SelectWorkspace', 'AppService.Workspace', 'AppService.WorkspaceDetails'].includes(method)) {
      return {
        ...result,
        indexVersion: '1',
        changes: [{ path: 'main.ts', status: 'modified', staged: true, reviewVersion: '1' }],
      };
    }
    return result;
  };
}

test('Vite renders the workbench without scanning other apps in build/', { timeout: 45000 }, async (t) => {
  const { page } = await previewPage(t);
  page.setDefaultTimeout(15000);
  // Reproduce a separate installation under build/ without copying React or
  // sharing the running developer's optimizer cache.
  await mkdir('build', { recursive: true });
  const fixture = await mkdtemp(resolve('build/dev-server-'));
  let server;
  t.after(async () => {
    await server?.close();
    await rm(fixture, { recursive: true, force: true });
  });
  const pkg = join(fixture, 'node_modules', 'build-only-icon');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'build-only-icon', main: 'index.js' }));
  await writeFile(join(pkg, 'index.js'), 'export default 1');
  await writeFile(join(fixture, 'index.html'), '<script type="module">import "build-only-icon"</script>');

  server = await createServer({
    cacheDir: join(fixture, 'cache'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false, watch: null },
  });
  await server.listen();
  const icon = page.locator('#root button svg').first();
  await page.goto(server.resolvedUrls.local[0]);
  await icon.waitFor();
  const { optimized } = server.environments.client.depsOptimizer.metadata;
  assert.ok(optimized['lucide-react']);
  assert.equal(optimized['build-only-icon'], undefined);
  await page.addInitScript({ content: '(' + desktop + ")({theme:'light',agent:'pi'}); (" + stagedWorkspace + ')();' });
  await page.reload();
  await icon.waitFor();

  await t.test('lazy model picker and first-run AI commit dialog work after reload', async () => {
    await page.locator('[data-native-chat-model-picker]:visible').click();
    const picker = page.locator('[data-agent-launch-picker]');
    await picker.locator('[cmdk-item]').first().waitFor();
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });

    await page.locator('[data-activity-item-id="changes"]').click();
    await page.getByRole('button', { name: '使用 AI 生成提交信息' }).click();
    const dialog = page.locator('[data-commit-generation-dialog]');
    const preview = await dialog.getByRole('button', { name: '{basePrompt}' }).getAttribute('title');
    assert.match(preview, /feat: .*fix\(git\): /);
    await dialog.getByRole('combobox', { name: '保存预设' }).click();
    await page.getByRole('option', { name: '仅保存到此存储库' }).click();
    await dialog.getByRole('button', { name: '生成', exact: true }).click();
    await page.locator('[data-source-control-primary]:enabled').waitFor();
    assert.equal(await page.getByRole('textbox', { name: '提交信息', exact: true }).inputValue(), 'docs: 更新示例文件');
    assert.deepEqual(await page.evaluate(() => window.generated), [
      '/alpha',
      'main',
      { agent: 'pi', agentArgs: '', prompt: '{basePrompt}' },
    ]);
  });
});
