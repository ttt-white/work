import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before } from 'node:test';
import { preview } from 'vite';
import { auditPopups } from './popup-audit.mjs';

const { webkit, chromium } = createRequire(import.meta.url)('playwright');
const useChromium = process.env.WORK_PREVIEW_BROWSER === 'chromium';
let server, browser;
before(async () => {
  server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0, open: false } });
  browser = useChromium
    ? await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
        // Repaint whole tiles so rounded edges do not depend on the preceding frame.
        args: ['--disable-partial-raster'],
      })
    : await webkit.launch({ executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

export async function previewPage(t) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await auditPopups(page, t);
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => {
    t.diagnostic(error.stack ?? error.message);
    errors.push(error.message);
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  return { page, url: server.resolvedUrls.local[0] };
}
