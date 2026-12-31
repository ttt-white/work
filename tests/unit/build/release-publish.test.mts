import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publishRelease } from '../../../scripts/release/publish.mjs';
import { auditHomepage } from '../../../scripts/release/audit-homepage.mjs';

test('各发行包使用同一份 Work MIT 许可证', () => {
  const license = readFileSync('LICENSE', 'utf8');
  for (const path of ['resources/licenses/work.txt', 'packages/plugin-sdk/LICENSE', 'deploy/work-relay/LICENSE']) {
    assert.equal(readFileSync(path, 'utf8'), license);
  }
});

function fixture() {
  const head = 'a'.repeat(40);
  const hash = 'sha256:' + 'b'.repeat(64);
  const calls: string[][] = [];
  const state = {
    private: false,
    tag: head,
    changedTag: '',
    published: [{ tagName: 'v0.4.0', isLatest: true, isDraft: false }],
    assets: [] as { name: string; state: string; digest: string }[],
    draft: true,
    corrupt: false,
    failures: 0,
  };
  let published = false;
  const gh = (args: string[]) => {
    calls.push(args);
    if (args[0] === 'api') {
      assert(args[1].startsWith('repos/ttt-white/work'));
      if (args[1] === 'repos/ttt-white/work') return String(state.private);
      if (args[1] === 'repos/ttt-white/work/commits/v0.5.1') return state.tag;
      if (args[1] === 'repos/ttt-white/work/releases/123') {
        return JSON.stringify({ tag_name: 'v0.5.1', draft: state.draft, assets: state.assets });
      }
      assert.fail('Unexpected API mutation or repository ' + args.join(' '));
    }
    if (args[1] === 'list') return JSON.stringify(state.published);
    if (args[1] === 'view') return args.includes('databaseId') ? '123' : 'release-url';
    if (args[1] === 'upload') {
      if (state.failures-- > 0) throw Error('Upload interrupted');
      state.assets = [{ name: 'work.zip', state: 'uploaded', digest: state.corrupt ? 'invalid' : hash }];
      if (state.changedTag) state.tag = state.changedTag;
      return '';
    }
    if (args.includes('--draft=false')) published = true;
    return '';
  };
  const run = () =>
    publishRelease({
      gh,
      head,
      version: '0.5.1',
      notes: 'Release',
      hashes: new Map([['work.zip', hash]]),
      directory: '/release',
      retryDelay: async () => {},
    });
  return { state, calls, run, wasPublished: () => published };
}

test('公开 Work 使用原有源码标签，逐项核对摘要后发布，不创建或移动标签', async () => {
  const f = fixture();
  assert.equal(await f.run(), 'release-url');
  assert(f.wasPublished());
  assert(f.calls.some((args) => args.includes('--verify-tag')));
  assert(!f.calls.flat().some((arg) => /work-source|git\/refs|matching-refs/.test(arg)));
});

for (const damage of ['private', 'tag', 'published', 'unexpected', 'corrupt', 'changedTag', 'notDraft'] as const) {
  test('拒绝不安全的发布状态 ' + damage, async () => {
    const f = fixture();
    if (damage === 'private') f.state.private = true;
    if (damage === 'tag') f.state.tag = 'c'.repeat(40);
    if (damage === 'published') f.state.published.push({ tagName: 'v0.5.1', isLatest: false, isDraft: false });
    if (damage === 'unexpected') f.state.assets.push({ name: 'source.go', state: 'uploaded', digest: 'x' });
    if (damage === 'corrupt') f.state.corrupt = true;
    if (damage === 'changedTag') f.state.changedTag = 'c'.repeat(40);
    if (damage === 'notDraft') f.state.draft = false;
    await assert.rejects(f.run());
    assert(!f.wasPublished());
  });
}

test('草稿上传中断可重试，已发布版本始终不能覆盖', async () => {
  const f = fixture();
  f.state.failures = 1;
  await f.run();
  assert.equal(f.calls.filter((args) => args[1] === 'upload').length, 2);
  assert(f.wasPublished());
});

test('官网仅允许静态产物，拒绝源码、源映射和符号链接', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'work-homepage-audit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'index.html'), '<html></html>');
  mkdirSync(join(directory, 'assets'));
  writeFileSync(join(directory, 'assets/site.js'), 'console.log(1)');
  assert.equal(auditHomepage(directory), 2);
  for (const file of ['source.go', 'page.tsx', 'site.js.map', 'private.key']) {
    writeFileSync(join(directory, file), 'invalid');
    assert.throws(() => auditHomepage(directory), /Unexpected website file/);
    rmSync(join(directory, file));
  }
  symlinkSync(join(directory, 'index.html'), join(directory, 'linked.html'));
  assert.throws(() => auditHomepage(directory), /symlinks/);
});
