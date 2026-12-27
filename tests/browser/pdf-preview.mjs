import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from './support/preview.mjs';
import { desktop } from './support/desktop.mjs';

// No embedded font or ToUnicode map. Rendering and searching 中文 therefore
// exercise the local Adobe-GB1 character maps and PDF worker, even offline.
function chineseDocument() {
  const stream = 'BT /F1 22 Tf 50 200 Td <4E2D6587> Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let pdf = '%PDF-1.7\n';
  const positions = [];
  for (const [index, body] of objects.entries()) {
    positions.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n');
    pdf += index + 1 + ' 0 obj\n' + body + '\nendobj\n';
  }
  const size = objects.length + 1;
  const offset = pdf.length;
  pdf += 'xref\n0 ' + size + '\n0000000000 65535 f \n' + positions.join('');
  pdf += 'trailer\n<< /Root 1 0 R /Size ' + size + ' >>\nstartxref\n' + offset + '\n%%EOF\n';
  return Buffer.from(pdf).toString('base64');
}

test('local PDF maps survive repeated offline open, Chinese search and close', async (t) => {
  const { page, url } = await previewPage(t);
  const fetched = new Set(),
    external = new Set();
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url());
    if (target.origin === new URL(url).origin || ['blob:', 'data:'].includes(target.protocol)) {
      fetched.add(target.pathname);
      return route.continue();
    }
    external.add(target.origin);
    return route.abort();
  });
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await page.addInitScript((content) => {
    const original = window.mygo.callWith;
    window.mygo.callWith = async (method, ...args) => {
      if (method === 'AppService.ListWorkspaceDirectory')
        return [{ path: 'sample.pdf', identity: 'sample.pdf', directory: false, version: '1' }];
      if (method === 'AppService.ReadEditorDocument') return { kind: 'pdf', content, version: '1', size: atob(content).length };
      const result = await original(method, ...args);
      if (['AppService.Workspace', 'AppService.WorkspaceDetails', 'AppService.SelectWorkspace'].includes(method))
        result.files = ['sample.pdf'];
      return result;
    };
  }, chineseDocument());
  await page.goto(url);
  await page.locator('[data-activity-item-id="explorer"]').click();
  const file = page.locator('[data-tree-file="sample.pdf"]');
  const preview = page.locator('[data-pdf-preview]');
  await file.waitFor();
  assert.equal(
    [...fetched].some((path) => /\.bcmap$|pdf\.worker/.test(path)),
    false,
  );
  for (let i = 0; i < 3; i++) {
    await file.click();
    await preview.locator('.textLayer').getByText('中文', { exact: true }).waitFor();
    await preview.getByRole('button', { name: '在 PDF 中查找' }).click();
    await preview.getByRole('textbox', { name: '在 PDF 中查找' }).fill('中文');
    await preview.getByRole('status').filter({ hasText: '1 / 1' }).waitFor();
    await page.getByRole('button', { name: '关闭选项卡 sample.pdf', exact: true }).click();
    await preview.waitFor({ state: 'detached' });
  }
  assert.deepEqual([...external], []);
  assert.ok([...fetched].some((path) => path.includes('/UniGB-UCS2-H-')));
  assert.ok([...fetched].some((path) => path.includes('/pdf.worker')));
  assert.ok([...fetched].filter((path) => path.endsWith('.bcmap')).length < 10);
});
