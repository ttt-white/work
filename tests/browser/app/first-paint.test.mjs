import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

const local = 'work-shell-preferences';
const old = 'chat-shell-preferences';
const remote = '?remote=demo';
const cases = [
  ['explicit dark', 'light', 'dark', { [local]: { theme: 'light', themeMode: 'dark' } }],
  ['system dark', 'dark', 'dark', { [local]: { theme: 'light', themeMode: 'system' } }],
  ['system light', 'light', 'light', { [local]: { theme: 'dark', themeMode: 'system' } }],
  ['current over legacy', 'dark', 'light', { [local]: { themeMode: 'light' }, [old]: { theme: 'dark' } }],
  ['legacy', 'light', 'dark', { [old]: { theme: 'dark' } }],
  ['remote', 'light', 'dark', { ['work:remote:demo:' + local]: { theme: 'dark' } }, remote],
  ['remote legacy', 'light', 'dark', { ['chat:remote:demo:' + old]: { theme: 'dark' } }, remote],
  ['isolated remote', 'dark', 'light', { [local]: { theme: 'dark' } }, remote],
  ['invalid preferences', 'dark', 'light', { [local]: '{' }],
];

for (const [name, system, expected, preferences, query = ''] of cases) {
  test('desktop first paint: ' + name, async (t) => {
    const { page, url } = await previewPage(t);
    await page.emulateMedia({ colorScheme: system });
    await page.addInitScript((entries) => {
      for (const [key, value] of Object.entries(entries)) {
        localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      }
    }, preferences);
    // Hold the production entry while the stylesheet and empty shell paint.
    const { promise, resolve } = Promise.withResolvers();
    await page.route('**/assets/index-*.js', async (route) => {
      await promise;
      await route.continue();
    });
    const paint = () =>
      page.evaluate(() => ({
        scheme: getComputedStyle(document.documentElement).colorScheme,
        background: getComputedStyle(document.body).backgroundColor,
      }));
    let first;
    try {
      await page.goto(url + query, { waitUntil: 'commit' });
      await page.locator('#root:empty').waitFor();
      first = await paint();
    } finally {
      resolve();
    }
    await page.locator('.app-layout[data-theme="' + expected + '"]').waitFor();
    for (const { scheme, background } of [first, await paint()]) {
      assert.equal(scheme, expected);
      assert.match(background, /^rgb\(/);
      assert.equal(
        background.match(/\d+/g).every((channel) => Number(channel) < 128),
        expected === 'dark',
        background,
      );
    }
  });
}
