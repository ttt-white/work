import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import runtime from '../../internal/backend/assets/data/testing-runtime.json' with { type: 'json' };

// Prepare the optional runtime for local use, using the app's reviewed descriptor.
// It is distributed separately and excluded from application packages.
export async function prepareTestingRuntime({ descriptor = runtime, root = 'resources', fetcher = fetch } = {}) {
  const { name, target, sha, size, url } = descriptor;
  assert.equal(basename(name), name);
  assert.match(target, /^(darwin|windows|linux)-(arm64|amd64)$/);
  assert.match(sha, /^[a-f0-9]{64}$/);
  assert(size > 0 && size <= 512 * 1024 * 1024);
  const dir = join(root, target, 'work-testing');
  const path = join(dir, name);
  const valid = (file) =>
    existsSync(file) && statSync(file).size === size && createHash('sha256').update(readFileSync(file)).digest('hex') === sha;
  if (valid(path)) return path;
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, '.' + name + '.' + process.pid + '.tmp.zip');
  try {
    const response = await fetcher(url);
    assert(response.ok && response.body, '无法下载固定版本的测试运行包');
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temp, { flags: 'wx' }));
    assert(valid(temp), '测试运行包大小或摘要不匹配');
    renameSync(temp, path);
    return path;
  } finally {
    rmSync(temp, { force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('测试运行包已校验：' + (await prepareTestingRuntime()));
}
