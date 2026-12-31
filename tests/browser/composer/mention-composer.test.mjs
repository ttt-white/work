import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

test('dismissed mentions stop ranking until a new or replaced trigger is edited', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent: 'codex' });
  await page.addInitScript(() => {
    const files = Array.from({ length: 600 }, (_, index) => 'src/audit-mention/feature-' + index + '.tsx');
    const original = window.mygo.callWith;
    window.mygo.callWith = async (...args) => {
      const result = await original(...args);
      return result?.recent ? { ...result, files } : result;
    };
    window.mentionComparisons = 0;
    Intl.Collator = new Proxy(Intl.Collator, {
      construct(target, args) {
        const collator = Reflect.construct(target, args);
        const compare = collator.compare;
        return new Proxy(collator, {
          get(target, property) {
            if (property === 'compare')
              return (a, b) => {
                if (a.startsWith('src/audit-mention/feature-') && b.startsWith('src/audit-mention/feature-')) {
                  window.mentionComparisons += 1;
                }
                return compare(a, b);
              };
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      },
    });
  });
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  const editor = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
  const menu = page.getByRole('listbox', { name: '输入建议' });
  await editor.fill('@fe');
  await menu.getByRole('option').nth(19).waitFor();
  assert.equal(await menu.getByRole('option').count(), 20);
  const ranked = await page.evaluate(() => window.mentionComparisons);
  assert.ok(ranked > 0, 'the open picker must actually rank matching file candidates');
  await editor.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.insertText('a');
  assert.equal(await editor.innerText(), '@fea');
  assert.equal(await menu.count(), 0);
  assert.equal(await page.evaluate(() => window.mentionComparisons), ranked, 'dismissed input must skip ranking');
  await editor.fill('@src');
  await menu.getByRole('option').nth(19).waitFor();
  assert.ok((await page.evaluate(() => window.mentionComparisons)) > ranked, 'replacing the token must resume ranking');
  await editor.press('Escape');
  await page.keyboard.insertText(' @fe');
  await menu.getByRole('option').nth(19).waitFor();
  assert.equal(await menu.getByRole('option').count(), 20);
  await editor.press('Enter');
  assert.equal(await editor.innerText(), '@src @src/audit-mention/feature-0.tsx ');
});
