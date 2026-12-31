import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { values, positionals } = parseArgs({ options: { list: { type: 'boolean' } }, allowPositionals: true });
const [suite, ...selectors] = positionals;
if (!['unit', 'browser'].includes(suite)) throw Error('Usage: run-tests.mjs unit|browser [--list] [directory|file ...]');
const directory = 'tests/' + suite;
const pattern = suite === 'unit' ? /\.test\.m[jt]s$/ : /\.test\.mjs$/;
const filters = selectors.map((path) => path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, ''));

function collect(dir) {
  const files = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir + '/' + entry.name;
    if (entry.isDirectory() && !['support', 'fixtures'].includes(entry.name)) files.push(...collect(path));
    if (entry.isFile() && pattern.test(entry.name)) files.push(path);
  }
  return files;
}

const files = collect(directory)
  .sort()
  .filter((path) => {
    const relative = path.slice(directory.length + 1);
    return (
      !filters.length || filters.some((name) => [path, relative].some((file) => file === name || file.startsWith(name + '/')))
    );
  });
if (!files.length) throw Error('No matching tests in ' + directory);
if (values.list) console.log(files.join('\n'));
else {
  const options = suite === 'browser' ? ['--test-concurrency=1'] : ['--experimental-strip-types'];
  const result = spawnSync(process.execPath, ['--test', ...options, ...files], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
