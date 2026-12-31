import assert from 'node:assert/strict';
import { lstatSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function auditHomepage(directory) {
  const allowed = new Set([
    '.html',
    '.css',
    '.js',
    '.json',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.svg',
    '.woff',
    '.woff2',
    '.ico',
    '.txt',
    '.avif',
    '.webm',
    '.mp4',
  ]);
  let count = 0;
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const stat = lstatSync(path);
      assert(!stat.isSymbolicLink(), 'Website may not contain symlinks');
      if (stat.isDirectory()) walk(path);
      else {
        assert(stat.isFile() && allowed.has(extname(name)), 'Unexpected website file: ' + path);
        count++;
      }
    }
  };
  assert(lstatSync(join(directory, 'index.html')).isFile(), 'Website requires index.html');
  walk(directory);
  return count;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Verified ' + auditHomepage(process.argv[2] || 'build/homepage') + ' website files');
}
