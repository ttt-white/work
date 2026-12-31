import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

function watchFixture() {
  const base = window.mygo.callWith;
  const watches = new Map();
  window.reads = [];
  window.partials = [];
  window.fallbacks = [];
  window.started = [];
  window.stopped = [];
  window.identities = {};
  window.entries = { '': ['docs', 'src'], docs: ['docs/notes.md'], src: ['src/old.ts'] };
  window.notify = (dir, ...events) => watches.get(dir)?.(events);
  window.mygo.callWith = async (method, args, options) => {
    const [project, dir, channel] = args;
    if (method === 'AppService.WatchWorkspaceDirectory') {
      window.started.push([project, dir]);
      watches.set(dir, channel.listener);
      // The native bridge sends an empty batch when the OS watch is armed.
      queueMicrotask(() => channel.listener([]));
      return new Promise((resolve) => {
        options.signal.addEventListener('abort', () => {
          window.stopped.push([project, dir]);
          watches.delete(dir);
          resolve();
        });
      });
    }
    const partial = method === 'AppService.ReadWorkspaceDirectoryEntries';
    const stream = method === 'AppService.StreamWorkspaceDirectory';
    if (partial || stream || method === 'AppService.ListWorkspaceDirectory') {
      let names = project === '/alpha' ? window.entries[dir] : ['beta.md'];
      if (partial) {
        window.partials.push([dir, channel.slice().sort()]);
        if (window.failPartial) throw new Error('Partial read failed');
        names = names.filter((name) => channel.includes(name));
      } else if (stream) window.reads.push(dir);
      else window.fallbacks.push(dir);
      if ((partial ? window.blockPartial : window.blockNext) === dir) {
        window.blockNext = window.blockPartial = null;
        window.blocked = options.signal;
        await new Promise((resolve) => (window.release = resolve));
      }
      const rows = names.map((path) => ({
        path,
        directory: path in window.entries,
        identity: window.identities[path] ?? path,
        version: '1',
        ignored: false,
        symlink: false,
      }));
      if (!stream) return rows;
      for (let i = 0; i < rows.length; i += 256) {
        if (window.omitChunk === dir && i > 0) break;
        channel.listener(rows.slice(i, i + 256));
      }
      return rows.length;
    }
    return base(method, args, options);
  };
}

async function open(t, clock = false) {
  const { page, url } = await previewPage(t);
  if (clock) await page.clock.install();
  await page.addInitScript({ content: '(' + desktop + ")({theme:'light',agent:'codex'});(" + watchFixture + ')();' });
  await page.goto(url);
  const tree = page.getByRole('tree', { name: '工作区文件' });
  const hide = async () => {
    await page.locator('[data-left-view="workspaces"]').click();
    await tree.waitFor({ state: 'detached' });
  };
  const show = () => page.locator('[data-left-view="files"]').click();
  for (const dir of ['docs', 'src']) {
    await tree.locator('[data-tree-dir="' + dir + '"]').click();
    await tree.locator('[data-tree-file^="' + dir + '/"]').waitFor();
  }
  await page.evaluate(() => (window.reads.length = 0));
  return { page, tree, hide, show };
}

const settle = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function openWide(t) {
  const fixture = await open(t);
  const { page, tree } = fixture;
  await page.evaluate(() => {
    window.entries.src = ['src/a.ts', ...Array.from({ length: 511 }, (_, i) => 'src/item' + i + '.ts')];
    window.notify('src', { op: 'hint', path: 'src' });
  });
  await tree.locator('[data-tree-file="src/a.ts"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.fallbacks), []);
  await page.evaluate(() => (window.reads.length = 0));
  return fixture;
}

test('an incomplete stream keeps its cached listing until the complete fallback has arrived', async (t) => {
  const { page, tree } = await openWide(t);
  await page.evaluate(() => {
    window.omitChunk = 'src';
    window.entries.src[0] = 'src/updated.ts';
    window.notify('src', { op: 'hint', path: 'src' });
  });
  await page.waitForFunction(() => window.fallbacks.length);
  assert.deepEqual(await page.evaluate(() => window.fallbacks), ['src']);
  await tree.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await tree.locator('[data-tree-file="src/item510.ts"]').waitFor();
});

test('a directory replaced at the same path drops its old children and resubscribes', async (t) => {
  const { page, tree, hide, show } = await open(t);
  await hide();
  await page.evaluate(() => {
    window.identities.src = 'replaced';
    window.entries.src = ['src/current.ts'];
    window.notify('', { op: 'remove', path: 'src' }, { op: 'create', path: 'src' });
  });
  await show();
  await tree.locator('[data-tree-file="src/current.ts"]').waitFor();
  assert.equal(await tree.locator('[data-tree-file="src/old.ts"]').count(), 0);
  assert.deepEqual(await page.evaluate(() => [window.stopped, window.started.at(-1)]), [[['/alpha', 'src']], ['/alpha', 'src']]);
});

test('a wide listing merges hidden renames, removals and additions in one partial request', async (t) => {
  const { page, tree, hide, show } = await openWide(t);
  await hide();
  await page.evaluate(() => {
    window.entries.src.splice(0, 2, 'src/b.ts', 'src/c.ts');
    window.notify('src', { op: 'rename', previous: 'src/a.ts', path: 'src/b.ts' });
    window.notify('src', { op: 'remove', path: 'src/item0.ts' }, { op: 'create', path: 'src/c.ts' });
    window.notify('src', { op: 'write', path: 'src/c.ts' });
  });
  assert.deepEqual(await page.evaluate(() => [window.reads, window.partials]), [[], []]);
  await show();
  await tree.locator('[data-tree-file="src/c.ts"]').waitFor();
  assert.deepEqual(
    await tree.locator('[data-tree-file^="src/"]').evaluateAll((rows) => rows.slice(0, 3).map((row) => row.dataset.treeFile)),
    ['src/b.ts', 'src/c.ts', 'src/item1.ts'],
  );
  assert.deepEqual(await page.evaluate(() => [window.reads, window.partials]), [
    [''],
    [['src', ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/item0.ts']]],
  ]);
  await page.evaluate(() => {
    window.entries.src.shift();
    window.notify('src', { op: 'remove', path: 'src/b.ts' });
  });
  await tree.locator('[data-tree-file="src/b.ts"]').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.partials.at(-1)), ['src', ['src/b.ts']]);
});

test('failed partial reads, too many queued paths and ignore rules reconcile the complete directory', async (t) => {
  const { page, tree, hide, show } = await openWide(t);
  await page.evaluate(() => {
    window.failPartial = true;
    window.entries.src[0] = 'src/fallback.ts';
    window.notify('src', { op: 'rename', previous: 'src/a.ts', path: 'src/fallback.ts' });
  });
  await tree.locator('[data-tree-file="src/fallback.ts"]').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.reads.sort(), window.partials.length]), [['', 'src'], 1]);
  await hide();
  await page.evaluate(() => {
    window.reads.length = 0;
    window.failPartial = false;
    window.entries.src[0] = 'src/batched.ts';
    for (let i = 0; i < 65; i++) window.notify('src', { op: 'write', path: 'src/item' + i + '.ts' });
  });
  await show();
  await tree.locator('[data-tree-file="src/batched.ts"]').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.reads.sort(), window.partials.length]), [['', 'src'], 1]);
  await page.evaluate(() => {
    window.reads.length = 0;
    window.notify('', { op: 'write', path: '.gitignore' });
  });
  await settle(page);
  assert.deepEqual(await page.evaluate(() => [window.reads.sort(), window.partials.length]), [['', 'docs', 'src'], 1]);
});

test('a superseded partial request cannot discard a newer listing or start a late fallback', async (t) => {
  const { page, tree } = await openWide(t);
  await page.evaluate(() => {
    window.blockPartial = 'src';
    window.entries.src[0] = 'src/b.ts';
    window.notify('src', { op: 'rename', previous: 'src/a.ts', path: 'src/b.ts' });
  });
  await page.waitForFunction(() => window.blocked);
  await page.evaluate(() => {
    window.entries.src[0] = 'src/c.ts';
    window.notify('src', { op: 'rename', previous: 'src/b.ts', path: 'src/c.ts' });
  });
  await tree.locator('[data-tree-file="src/c.ts"]').waitFor();
  await page.evaluate(() => window.release());
  await settle(page);
  assert.equal(await tree.locator('[data-tree-file="src/a.ts"],[data-tree-file="src/b.ts"]').count(), 0);
  assert.deepEqual(await page.evaluate(() => [window.blocked.aborted, window.reads.filter(Boolean)]), [true, ['src']]);
});

test('quick Files switches reuse native watches and coalesce changes received while hidden', async (t) => {
  const { page, tree, hide, show } = await open(t);
  for (let i = 0; i < 3; i++) {
    await hide();
    await show();
    await tree.locator('[data-tree-file="src/old.ts"]').waitFor();
  }
  await settle(page);
  assert.deepEqual(await page.evaluate(() => [window.reads, window.started.length, window.stopped]), [[], 3, []]);
  await hide();
  await page.evaluate(() => {
    window.entries.src = ['src/new.ts'];
    window.notify('src', { op: 'remove', path: 'src/old.ts' });
    window.notify('src', { op: 'create', path: 'src/new.ts' });
    window.notify('src', { op: 'write', path: 'src/new.ts' });
  });
  assert.deepEqual(await page.evaluate(() => window.reads), []);
  await show();
  await tree.locator('[data-tree-file="src/new.ts"]').waitFor();
  assert.equal(await tree.locator('[data-tree-file="src/old.ts"]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.reads.sort()), ['', 'src']);
  await hide();
  await page.evaluate(() => {
    window.reads.length = 0;
    window.notify('', { op: 'rename', previous: '.gitignore', path: 'other' });
  });
  await show();
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.reads.sort()), ['', 'docs', 'src']);
});

test('a hidden read is canceled and restarted once, and its late result cannot replace the fresh listing', async (t) => {
  const { page, tree, hide, show } = await open(t);
  await page.evaluate(() => {
    window.blockNext = 'src';
    window.notify('src', { op: 'write', path: 'src/old.ts' });
  });
  await page.waitForFunction(() => window.blocked);
  await hide();
  await page.waitForFunction(() => window.blocked.aborted);
  await page.evaluate(() => {
    window.entries.src = ['src/replaced.ts'];
    window.reads.length = 0;
  });
  await show();
  const file = tree.locator('[data-tree-file="src/replaced.ts"]');
  await file.waitFor();
  await page.evaluate(() => window.release());
  await settle(page);
  assert.ok(await file.isVisible());
  assert.deepEqual(await page.evaluate(() => window.reads), ['src']);
});

test('idle watches expire, cached rows stay visible during revalidation, and switching projects releases the old watches', async (t) => {
  const { page, tree, hide, show } = await open(t, true);
  await hide();
  await page.clock.fastForward(31_000);
  await page.waitForFunction(() => window.stopped.length === 3);
  await page.evaluate(() => {
    window.blockNext = 'src';
    window.entries.src = ['src/current.ts'];
  });
  await show();
  await page.waitForFunction(() => window.blocked);
  assert.ok(await tree.locator('[data-tree-file="src/old.ts"]').isVisible());
  assert.equal(await tree.locator('.animate-spin').count(), 0);
  await page.evaluate(() => window.release());
  await tree.locator('[data-tree-file="src/current.ts"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.reads.sort()), ['', 'docs', 'src']);
  await hide();
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await page.waitForFunction(() => window.stopped.length === 6);
  await show();
  await tree.locator('[data-tree-file="beta.md"]').waitFor();
  assert.equal(await tree.locator('[data-tree-file^="src/"]').count(), 0);
});
