import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { auditDesktopArchive, reportPackageSizes } from '../../../scripts/release/audit-desktop.mjs';

test('真实归档允许应用资源，拒绝夹带测试运行包、依赖、源码、缓存与用户数据', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'work-package-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const target of ['darwin-arm64', 'windows-amd64', 'linux-amd64']) {
    const contents = join(root, target);
    const prefix = target.startsWith('darwin') ? 'Work.app/Contents/Resources/' : '';
    const add = (name: string) => {
      const path = join(contents, prefix + name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'fixture');
    };
    add('frontend.zip');
    add('licenses/orca.txt');
    add('licenses/work.txt');
    const archive = join(root, target + '.tar.gz');
    const pack = () => execFileSync('tar', ['-czf', archive, '-C', contents, '.']);
    pack();
    assert(auditDesktopArchive(archive, target) > 0);
    for (const extra of [
      'work-testing/runtime.zip',
      'node_modules/node/index.js',
      'source/main.go',
      '.cache/browser',
      'uploads/user.json',
    ]) {
      add(extra);
      pack();
      assert.throws(() => auditDesktopArchive(archive, target), /Unexpected application package content/);
      rmSync(join(contents, prefix, extra.split('/')[0]), { recursive: true });
    }
  }
});

test('下载包超过 30 MB 才提醒，临界值不提醒且重复文件只报告一次', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'work-package-size-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const below = join(root, 'below.dmg');
  const exact = join(root, 'exact.dmg');
  const over = join(root, 'over.dmg');
  for (const path of [below, exact, over]) writeFileSync(path, '');
  truncateSync(below, 20_000_001);
  truncateSync(exact, 30_000_000);
  truncateSync(over, 30_000_001);
  const warnings: string[] = [];
  const sizes = reportPackageSizes([below, exact, over, over], { warn: (message: string) => warnings.push(message) });
  assert.deepEqual(
    sizes.map((item: { overLimit: boolean }) => item.overLimit),
    [false, false, true],
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /over\.dmg/);
  assert.match(warnings[0], /超过 30 MB/);
});
