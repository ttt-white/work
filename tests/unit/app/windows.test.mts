import assert from 'node:assert/strict';
import { test } from 'node:test';
import { absoluteFilePath, terminalDropText, workspaceFileUri } from '../../../src/chat/features/workspace/lib/workspace-drag.ts';

test('Windows explorer preserves drives, UNC shares and extended paths in local file links', () => {
  const unc = absoluteFilePath('//server/share/', '目录/a b#1.md');
  assert.equal(unc, '\\\\server\\share\\目录\\a b#1.md');
  assert.equal(workspaceFileUri(unc), 'file://server/share/%E7%9B%AE%E5%BD%95/a%20b%231.md');
  assert.equal(workspaceFileUri('\\\\?\\UNC\\server\\share\\a.txt'), 'file://server/share/a.txt');
  assert.equal(workspaceFileUri('\\\\?\\D:\\work\\100%.txt'), 'file:///D:/work/100%25.txt');
  assert.equal(absoluteFilePath('D:/', 'a/b'), 'D:\\a\\b');
});

test('Windows terminal quotes the selected shell and rejects expansion across dropped names', () => {
  const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const cmd = 'C:\\Windows\\System32\\CMD.EXE';
  const file = "C:\\work\\it's $name.txt";
  assert.equal(terminalDropText([file], true, pwsh), "'C:\\work\\it''s $name.txt'");
  assert.equal(terminalDropText(['C:\\work\\a\x60b'], true), "'C:\\work\\a\x60b'");
  assert.equal(terminalDropText([file], true, cmd), '"' + file + '"');
  assert.equal(terminalDropText(['C:\\A & B', 'D:\\test.md'], true, cmd), '"C:\\A & B" D:\\test.md');
  assert.equal(terminalDropText(['C:\\100%.txt'], true, cmd), '"C:\\100%.txt"');
  assert.equal(terminalDropText(['C:\\%USERPROFILE%'], true, cmd), '');
  assert.equal(terminalDropText(['C:\\a%', 'C:\\b%'], true, cmd), '');
  assert.equal(terminalDropText(['C:\\a!b'], true, cmd), '');
  for (const unsafe of ['a\rb', 'a\nb', 'a\x1bb', 'a"b', 'a”b']) {
    assert.equal(terminalDropText(['C:\\first', unsafe], true, pwsh), '');
  }
});

test('window controls use the local desktop while terminal paths use the selected remote host', async (t) => {
  const initial = Object.getOwnPropertyDescriptor(globalThis, 'location');
  t.after(() => {
    if (initial) Object.defineProperty(globalThis, 'location', initial);
    else Reflect.deleteProperty(globalThis, 'location');
    Reflect.deleteProperty(navigator, 'platform');
  });
  for (const [viewer, host] of [
    ['Win32', 'linux'],
    ['MacIntel', 'windows'],
    ['Win32', 'windows'],
    ['Win32', ''],
  ] as const) {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: viewer });
    const search = host ? '?remote=example&hostOS=' + host : '';
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { search } });
    const hints = await import('../../../src/chat/shared/lib/remote-window.ts?' + viewer + '-' + host);
    assert.equal(hints.windowsDesktop, viewer === 'Win32');
    assert.equal(hints.windowsHost, host ? host === 'windows' : viewer === 'Win32');
  }
});
