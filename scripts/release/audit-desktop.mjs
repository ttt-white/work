import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

// Download sizes use decimal MB, matching the user's 30 MB notification limit.
export const packageSizeLimit = 30_000_000;

const licenses = ['esbuild', 'orca', 'rscode', 'work'].map((name) => 'licenses/' + name + '.txt');
const common = ['frontend.zip', 'icon.png', ...licenses];
const files = {
  darwin: [
    'Work.app/Contents/Info.plist',
    'Work.app/Contents/PkgInfo',
    'Work.app/Contents/MacOS/Work',
    'Work.app/Contents/_CodeSignature/CodeResources',
    'Work.app/Contents/Frameworks/libDictation.dylib',
    'Work.app/Contents/Frameworks/libNativeview.dylib',
    ...[...common, 'AppIcon.icns', 'libSqlitecore.dylib', 'bin/work'].map((name) => 'Work.app/Contents/Resources/' + name),
  ],
  windows: [...common, '.mygo-files', 'Work.exe', 'Sqlitecore.dll', 'bin/work.exe'],
  linux: [...common, '.mygo-files', 'work', 'libSqlitecore.so', 'bin/work', 'work.desktop', 'work.png'],
};

export function auditDesktopArchive(file, target) {
  assert.match(target, /^(darwin|windows|linux)-(arm64|amd64)$/);
  const allowed = new Set(files[target.split('-')[0]]);
  const directories = new Set();
  for (const name of allowed) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'));
  }
  const entries = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split(/\r?\n/);
  assert(entries.length > 0 && entries[0], 'Empty application archive: ' + file);
  for (const entry of entries) {
    const name = entry.replace(/^\.\//, '');
    if (!name || name === '.') continue;
    const directory = name.endsWith('/');
    assert(
      directory ? directories.has(name.slice(0, -1)) : allowed.has(name),
      'Unexpected application package content: ' +
        entry +
        '. Keep optional runtimes, dependencies, sources, caches and user data separate.',
    );
  }
  return entries.length;
}

export function reportPackageSizes(paths, { warn = console.warn } = {}) {
  return [...new Set(paths)].map((path) => {
    const bytes = statSync(path).size;
    const result = { name: basename(path), bytes, MB: +(bytes / 1_000_000).toFixed(2), overLimit: bytes > packageSizeLimit };
    if (result.overLimit)
      warn(
        '包体积提醒：' + result.name + ' 为 ' + result.MB + ' MB，超过 30 MB。发布前须向用户说明体积、与上一版的差异及主要内容。',
      );
    return result;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  auditDesktopArchive(process.argv[3], process.argv[2]);
  console.table(reportPackageSizes([process.argv[3]]));
}
