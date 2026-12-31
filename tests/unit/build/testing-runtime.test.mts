import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareTestingRuntime } from '../../../scripts/release/prepare-testing-runtime.mjs';

test('独立测试运行包只复用匹配内容，拒绝损坏下载并保留原文件', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'work-testing-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from('verified runtime fixture');
  const descriptor = {
    name: 'test.zip',
    target: 'darwin-arm64',
    size: bytes.length,
    sha: createHash('sha256').update(bytes).digest('hex'),
    url: 'https://example.invalid/runtime',
  };
  let requests = 0;
  const fetcher = async () => {
    requests++;
    return new Response(bytes);
  };
  const path = await prepareTestingRuntime({ root, descriptor, fetcher });
  assert.deepEqual(readFileSync(path), bytes);
  await prepareTestingRuntime({ root, descriptor, fetcher });
  assert.equal(requests, 1);
  writeFileSync(path, 'old runtime');
  await assert.rejects(prepareTestingRuntime({ root, descriptor, fetcher: async () => new Response('corrupt') }));
  assert.equal(readFileSync(path, 'utf8'), 'old runtime');
  await prepareTestingRuntime({ root, descriptor, fetcher });
  assert.deepEqual(readFileSync(path), bytes);
});
