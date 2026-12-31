// Driven by TestMobileNativeInference. Only the desktop loads in backend.test:
// persisting the phone's CryptoKey inside WKWebView can prompt for a login keychain.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await lines.next()).value);
const { url, invite, pin } = await receive();
assert.match(url, /^https:\/\/127\.0\.0\.1:\d+\/mobile\/$/);
const browser = await chromium.launch({ headless: false, args: ['--ignore-certificate-errors-spki-list=' + pin] });
try {
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  page.setDefaultTimeout(12000);
  const issues = [];
  page.on('pageerror', (error) => issues.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const answer = page.locator('[data-mobile-answer]');
  const send = button('发送消息');
  const ask = async (word) => {
    await page
      .getByLabel('消息', { exact: true })
      .fill('写出 Python 表达式 "' + word + '".upper() 的执行结果，然后用中文说明这个方法的用途，举一个例子。');
    await send.click();
  };
  await page.goto(url + '#pair=' + invite).catch(() => {
    throw new Error('Unable to load the temporary mobile site'); // Do not log the invitation.
  });
  await button('请求连接').click();
  await page.getByText('请在电脑上确认').waitFor();
  console.log('pair');
  const project = page.getByRole('button', { name: /MobileProject/ }).first();
  await project.waitFor();
  // Reload the real worker and its IndexedDB vault, without another invitation.
  assert.ok(page.url() === url, 'the H5 entry must consume the invitation before reloading');
  await page.reload();
  await page
    .getByRole('button', { name: /Office/ })
    .first()
    .click();
  await project.click();
  await button('AI 对话').click();
  await page.evaluate(() => {
    const samples = new Set();
    let start, firstMs;
    document
      .querySelector('[aria-label="发送消息"]')
      .addEventListener('click', () => (start = performance.now()), { once: true });
    const observer = new MutationObserver(() => {
      const text = document.querySelector('[data-mobile-answer]')?.innerText.trim();
      if (text && start != null) {
        firstMs ??= Math.round(performance.now() - start);
        samples.add(text);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    window.finishStream = () => {
      observer.disconnect();
      return { samples: samples.size, firstMs, totalMs: Math.round(performance.now() - start) };
    };
  });
  await ask('spring');
  await answer.filter({ hasText: 'SPRING' }).waitFor({ timeout: 24000 });
  await button('复制回答').waitFor({ timeout: 24000 });
  console.log(JSON.stringify(await page.evaluate(() => window.finishStream())));
  assert.equal(await receive(), 'drop');
  await button('新对话').click();
  await answer.waitFor({ state: 'hidden' });
  await ask('summer');
  await button('核对原任务').waitFor();
  assert.ok(await send.isDisabled());
  console.log('recover');
  assert.equal(await receive(), 'recover');
  await button('核对原任务').click();
  await answer.filter({ hasText: 'SUMMER' }).waitFor({ timeout: 24000 });
  await button('复制回答').waitFor({ timeout: 24000 });
  assert.deepEqual(issues, []);
} finally {
  await browser.close();
  await lines.return();
}
