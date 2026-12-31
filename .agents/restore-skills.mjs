import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Work snapshots include local adaptations. skills-lock.json tracks Apple's upstream separately.
const commit = 'd756ecffa3de3cf27bb84fb07e14eac6a68ac642';
const trees = {
  'apple-design': '068c505e0475696fa52f1aebfaaa1090f7e7f2b7',
  shadcn: '0a31c3c2535a62b22bf23a1b10a142178a6b7dbf',
};
const root = fileURLToPath(new URL('../', import.meta.url));
const skills = join(root, '.agents', 'skills');

function git(args, input) {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: root, input, maxBuffer: 16 * 1024 * 1024 });
}

function extract(name, tree, directory) {
  let actual;
  try {
    actual = git(['rev-parse', '--verify', commit + ':.agents/skills/' + name])
      .toString()
      .trim();
  } catch {
    throw new Error('Missing Work snapshot. Run git fetch origin ' + commit + ' and retry pnpm skills:restore.');
  }
  if (actual !== tree) throw new Error(name + ': unexpected snapshot tree');

  // Use raw Git objects so line-ending filters and archive attributes cannot change the snapshot.
  const entries = git(['ls-tree', '-rz', tree])
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/.exec(entry);
      if (!match || match[3].split('/').some((part) => !part || part === '.' || part === '..' || /[\\:]/.test(part))) {
        throw new Error(name + ': invalid tree entry ' + entry);
      }
      return { mode: parseInt(match[1], 8), id: match[2], path: join(directory, match[3]) };
    });
  const data = git(['cat-file', '--batch'], entries.map(({ id }) => id + '\n').join(''));
  let start = 0;
  for (const { mode, id, path } of entries) {
    const end = data.indexOf(10, start);
    const [object, type, size] = data.toString('ascii', start, end).split(' ');
    const bytes = data.subarray(end + 1, end + 1 + Number(size));
    const hash = createHash('sha1')
      .update('blob ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex');
    if (object !== id || type !== 'blob' || hash !== id) throw new Error(name + ': invalid blob ' + id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { flag: 'wx', mode: mode & 0o777 });
    start = end + 2 + bytes.length;
  }
}

mkdirSync(skills, { recursive: true });
for (const [name, tree] of Object.entries(trees)) {
  const target = join(skills, name);
  if (existsSync(target)) {
    console.log(name + ': keeping existing installation');
    continue;
  }
  const temp = mkdtempSync(join(skills, '.restore-'));
  try {
    extract(name, tree, temp);
    renameSync(temp, target);
    console.log(name + ': restored from ' + commit);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
