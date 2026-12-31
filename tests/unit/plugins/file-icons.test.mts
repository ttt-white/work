import assert from 'node:assert/strict';
import test from 'node:test';
import { iconURL, usesTextColor, type IconTheme } from '../../../src/chat/plugins/appearance/file-icons.ts';

const theme: IconTheme = {
  files: {
    file: 'default',
    folder: 'folder',
    opened: 'expanded',
    src: 'src',
    lib: 'lib',
    ts: 'TS',
    dts: 'DTS',
    pkg: 'package',
    json: 'JSON',
  },
  icons: { file: 'file', folder: 'folder', 'folder-open': 'opened' },
  fileNames: { 'package.json': 'pkg' },
  folderNames: { src: 'src' },
  folderNamesExpanded: { lib: 'lib' },
  fileExtensions: { ts: 'ts', 'd.ts': 'dts', json: 'json' },
};

test('图标优先匹配完整文件名和复合后缀，兼容本机与 Windows 路径', () => {
  assert.equal(iconURL(theme, '/ui/PACKAGE.JSON'), 'package');
  assert.equal(iconURL(theme, 'C:\\src\\model.D.TS'), 'DTS');
  assert.equal(iconURL(theme, 'lib/test.model.ts'), 'TS');
  assert.equal(iconURL(theme, 'src/data.json'), 'JSON');
  assert.equal(iconURL(theme, 'LICENSE'), 'default');
  assert.equal(iconURL(theme, 'constructor'), 'default');
  assert.equal(iconURL(theme, 'index.__proto__'), 'default');
  assert.equal(iconURL(undefined, 'file.ts'), undefined);
  assert.equal(iconURL({ ...theme, fileExtensions: null, icons: {} }, 'file.ts'), undefined);
});

test('文件夹在展开、折叠和缺少专用图标时按优先级匹配', () => {
  assert.equal(iconURL(theme, 'C:\\src\\', true), 'src');
  assert.equal(iconURL(theme, '/app/SRC/', true, true), 'expanded');
  assert.equal(iconURL(theme, '/app/lib', true, true), 'lib');
  assert.equal(iconURL(theme, '/app/lib', true, false), 'folder');
  assert.equal(iconURL({ ...theme, icons: { folder: 'folder' } }, 'src', true, true), 'src');
});

test('纯 currentColor 图标可继承前景色，保留混合配色和非 SVG 图像', () => {
  const svg = (content: string) => 'data:image/svg+xml;base64,' + btoa('<svg>' + content + '</svg>');
  assert.ok(usesTextColor(theme, svg('<path fill="none" stroke="currentColor"/>')));
  assert.ok(usesTextColor(theme, svg('<path style="fill:currentColor; stroke: none"/>')));
  assert.equal(usesTextColor(theme, svg('<path fill="currentColor" stroke="#f00"/>')), false);
  assert.equal(usesTextColor(theme, svg('<style>path{fill:#f00}</style><path stroke="currentColor"/>')), false);
  assert.equal(usesTextColor(theme, svg('<path fill="url(#gradient)"/>')), false);
  assert.equal(usesTextColor(theme, 'data:image/png;base64,aaaa'), false);
  assert.equal(usesTextColor(theme, 'data:image/svg+xml;base64,%%%'), false);
});
