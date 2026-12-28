import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from './support/preview.mjs';
import { desktop } from './support/desktop.mjs';

async function markdown(t, content) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await page.addInitScript((initial) => {
    window.documents = { 'notes.md': initial, 'other.md': 'Other document' };
    window.saved = [];
    const call = window.mygo.callWith.bind(window.mygo);
    window.mygo.callWith = async (method, args) => {
      const files = Object.keys(window.documents);
      switch (method.replace('AppService.', '')) {
        case 'SelectWorkspace':
        case 'Workspace':
        case 'WorkspaceDetails':
          return { ...(await call(method, args)), files };
        case 'ListWorkspaceDirectory':
          return files.map((path) => ({ path, directory: false, identity: path, ignored: false, symlink: false, version: '1' }));
        case 'ReadEditorPreview':
        case 'ReadEditorDocument':
          return { kind: 'text', content: window.documents[args[1]], linked: false };
        case 'SaveEditorText':
          if (window.documents[args[1]] !== args[2]) throw new Error('baseline changed');
          window.documents[args[1]] = args[3];
          window.saved.push(args[3]);
          return '2';
        default:
          return call(method, args);
      }
    };
  }, content);
  await page.goto(url);
  const toggle = page.locator('[data-activity-item-id="explorer"]');
  await toggle.waitFor();
  const tree = page.getByRole('tree', { name: '工作区文件' });
  if (!(await tree.isVisible())) await toggle.click();
  const file = (name) => tree.locator('[data-tree-file="' + name + '.md"]');
  await file('notes').waitFor();
  const editor = page.getByRole('textbox', { name: '富文本编辑器' });
  return { page, file, editor };
}

test('rich list edits keep adjacent lists, source markers and CRLF through a desktop save and reopen', async (t) => {
  const original = '* first\r\n- second\r\n';
  const { page, file, editor } = await markdown(t, original);
  await file('notes').click();
  await editor.waitFor();
  assert.equal(await editor.locator('ul').count(), 2);
  await editor.getByText('first').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' edited');
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForFunction(() => window.saved.length > 0);
  assert.equal(await page.evaluate(() => window.saved[0]), original.replace('first', 'first edited'));
  await file('other').click();
  await editor.getByText('Other document').waitFor();
  await file('notes').click();
  await editor.getByText('first edited').waitFor();
  assert.equal(await editor.locator('ul').count(), 2);
});

test('a dense Markdown file defaults to source and can be opened explicitly', async (t) => {
  const { page, file, editor } = await markdown(t, ('x'.repeat(18) + '\n\n').repeat(5000));
  const measure = async (name, ready) => {
    await page.evaluate(() => {
      window.maxFrame = 0;
      window.from = window.frame = performance.now();
      const check = () => {
        const now = performance.now();
        window.maxFrame = Math.max(window.maxFrame, now - window.frame);
        window.frame = now;
        window.raf = requestAnimationFrame(check);
      };
      window.raf = requestAnimationFrame(check);
    });
    await file(name).click();
    await ready.waitFor({ timeout: 15000 });
    t.diagnostic(
      name +
        ' ' +
        JSON.stringify(
          await page.evaluate(async () => {
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            cancelAnimationFrame(window.raf);
            return { elapsedMs: performance.now() - window.from, longestFrameMs: window.maxFrame };
          }),
        ),
    );
  };
  const notice = page.getByText(/段落较多/);
  await measure('notes', notice);
  await measure('other', editor.getByText('Other document'));
  await measure('notes', notice);
  await page.getByRole('button', { name: '仍然打开' }).click();
  await editor.waitFor({ timeout: 15000 });
  assert.equal(await editor.locator('p').count(), 5000);
});
