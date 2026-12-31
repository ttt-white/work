import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { collectParts, groups, preparedFiles, sealPart, verifyPart } from '../../../scripts/release/pipeline.mjs';
import { digest } from '../../../scripts/release/verify.mjs';
import { sizeReport } from '../../../scripts/release/size-report.mjs';

const pipelineURL = new URL('../../../scripts/release/pipeline.mjs', import.meta.url).href;
const source = 'a'.repeat(40);
const frontend = 'b'.repeat(64);
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'work-release-parts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'parts');
  const part = (kind: string) => join(root, 'work-part-' + kind);
  for (const kind of ['common', ...groups]) {
    mkdirSync(part(kind), { recursive: true });
    writeFileSync(join(part(kind), kind + '.zip'), kind);
    sealPart(part(kind), kind, source, frontend);
  }
  const edit = (kind: string, change: (receipt: any) => void) => {
    const path = join(part(kind), 'receipt.json');
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    change(receipt);
    writeFileSync(path, JSON.stringify(receipt));
  };
  return { dir, root, part, edit, output: join(dir, 'output') };
}

test('跨任务汇总保持资产字节，重新生成完整摘要且不发布收据', (t) => {
  const { root, part, output } = fixture(t);
  collectParts(root, output, source);
  for (const kind of ['common', ...groups]) {
    const file = kind + '.zip';
    assert.equal(digest(join(output, file)), digest(join(part(kind), file)));
    assert(readFileSync(join(output, 'SHA256SUMS'), 'utf8').includes(digest(join(output, file)) + '  ' + file));
  }
  assert.throws(() => readFileSync(join(output, 'receipt.json')));
  assert.throws(() => collectParts(root, output, source), /empty/);
});
for (const damage of ['modified', 'missing', 'extra', 'symlink']) {
  test('拒绝收据封存后的 ' + damage + ' 文件', (t) => {
    const { part } = fixture(t);
    const file = join(part('windows'), 'windows.zip');
    if (damage === 'modified') writeFileSync(file, 'changed');
    if (damage === 'missing') rmSync(file);
    if (damage === 'extra') writeFileSync(join(part('windows'), 'source.go'), 'source');
    if (damage === 'symlink') {
      rmSync(file);
      symlinkSync('/etc/hosts', file);
    }
    assert.throws(() => verifyPart(part('windows'), 'windows', source));
  });
}
for (const field of ['source', 'version', 'frontend', 'kind', 'schema']) {
  test('拒绝不同 ' + field + ' 的产物混入', (t) => {
    const { root, output, edit } = fixture(t);
    edit('windows', (receipt) => {
      receipt[field] = field === 'frontend' ? 'c'.repeat(64) : 'other';
    });
    assert.throws(() => collectParts(root, output, source));
    assert.throws(() => readFileSync(join(output, 'SHA256SUMS')));
  });
}

test('拒绝缺少、额外的分片和分片之间的重复资产名', (t) => {
  const { root, part, edit, output } = fixture(t);
  copyFileSync(join(part('darwin'), 'darwin.zip'), join(part('windows'), 'darwin.zip'));
  edit('windows', (r) => {
    r.files['darwin.zip'] = digest(join(part('windows'), 'darwin.zip'));
  });
  assert.throws(() => collectParts(root, output, source), /Duplicate/);
  rmSync(part('windows'), { recursive: true });
  assert.throws(() => collectParts(root, output, source), /release parts/);
  mkdirSync(part('unknown'));
  assert.throws(() => collectParts(root, output, source), /release parts/);
});

test('拒绝源目录和预制 SHA256SUMS 作为发行资产', (t) => {
  const { root, part, output } = fixture(t);
  rmSync(join(part('common'), 'receipt.json'));
  mkdirSync(join(part('common'), 'source'));
  writeFileSync(join(part('common'), 'source/main.go'), 'source');
  sealPart(part('common'), 'common', source, frontend);
  assert.throws(() => collectParts(root, output, source), /Invalid release asset/);
  rmSync(join(part('common'), 'receipt.json'));
  rmSync(join(part('common'), 'source'), { recursive: true });
  writeFileSync(join(part('common'), 'SHA256SUMS'), 'fake');
  sealPart(part('common'), 'common', source, frontend);
  assert.throws(() => collectParts(root, output, source), /Invalid release asset/);
});

test('体积报告在 30 MB 及以下通过，使用新阈值展示状态', (t) => {
  const { dir } = fixture(t);
  const packages = join(dir, 'packages');
  mkdirSync(packages);
  for (const [name, bytes] of [
    ['below.zip', 20_000_001],
    ['exact.zip', 30_000_000],
  ] as const) {
    const path = join(packages, name);
    writeFileSync(path, '');
    truncateSync(path, bytes);
  }
  const report = sizeReport(packages, undefined);
  assert.match(report, /30,000,000 字节/);
  assert.match(report, /below\.zip.*通过/);
  assert.match(report, /exact\.zip.*通过/);
  assert.doesNotMatch(report, /⚠|主要占用/);
});

test('体积报告覆盖独立 ZIP，给出上一版差异和主要文件', (t) => {
  const { dir } = fixture(t);
  const packages = join(dir, 'packages');
  mkdirSync(packages);
  const payload = join(dir, 'payload');
  writeFileSync(payload, Buffer.alloc(30_000_001));
  const file = 'work-plugin-1.0.0.zip';
  execFileSync('zip', ['-0', '-j', join(packages, file), payload]);
  const report = sizeReport(packages, { tag_name: 'v0.1.0', assets: [{ name: 'work-plugin-0.9.0.zip', size: 29_000_000 }] });
  assert.match(report, /超过 30 MB/);
  assert.match(report, /v0.1.0/);
  assert.match(report, /payload：30,000,001 B/);
  assert.match(report, /\+1,000,/);
});

test('跨任务准备文件保留隐藏清单并拒绝夹带源码', (t) => {
  const { dir } = fixture(t);
  const checkout = join(dir, 'checkout');
  const prepared = join(checkout, 'build/release-prepared');
  const names = ['dist/.vite/manifest.json', 'dist/index.html', ...preparedFiles];
  for (const name of names) {
    mkdirSync(join(prepared, name, '..'), { recursive: true });
    writeFileSync(join(prepared, name), name);
  }
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim();
  sealPart(prepared, 'prepared', head, digest(join(prepared, 'build/frontend.zip')));
  const run = () =>
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e', 'const { restorePrepared } = await import(process.argv[1]); restorePrepared();', pipelineURL],
      {
        cwd: checkout,
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, GIT_DIR: gitDir },
      },
    );
  mkdirSync(join(prepared, 'internal'));
  writeFileSync(join(prepared, 'internal/source.go'), 'source');
  rmSync(join(prepared, 'receipt.json'));
  sealPart(prepared, 'prepared', head, digest(join(prepared, 'build/frontend.zip')));
  assert.throws(run, /Unexpected prepared file/);
  assert.throws(() => readFileSync(join(checkout, 'src/mygo.ts')));
  rmSync(join(prepared, 'internal'), { recursive: true });
  rmSync(join(prepared, 'receipt.json'));
  sealPart(prepared, 'prepared', head, digest(join(prepared, 'build/frontend.zip')));
  run();
  assert.equal(readFileSync(join(checkout, 'dist/.vite/manifest.json'), 'utf8'), 'dist/.vite/manifest.json');
  assert.equal(readFileSync(join(checkout, 'src/mygo.ts'), 'utf8'), 'src/mygo.ts');
  assert.throws(run, /stale dist/);
});
