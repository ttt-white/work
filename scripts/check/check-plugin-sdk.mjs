import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pluginDirectory } from '../build/plugin-directory.mjs';

const { values } = parseArgs({ options: { 'plugin-repo': { type: 'string' }, write: { type: 'boolean', default: false } } });
const root = fileURLToPath(new URL('../../', import.meta.url));
const plugins = resolve(values['plugin-repo'] ?? process.env.WORK_PLUGIN_REPO ?? resolve(root, '../../插件'));
const canonical = await readFile(resolve(root, 'packages/plugin-sdk/src/sdk.ts'));
for (const name of ['插件开发包', '消息', '文档流程助手']) {
  const path = resolve(pluginDirectory(plugins, name), 'src/sdk.ts');
  if (values.write) await writeFile(path, canonical);
  else if (!(await readFile(path)).equals(canonical)) throw new Error('公共 SDK 不一致：' + path + '；使用 --write 从宿主同步');
}
console.log(values.write ? '公共 SDK 与消息插件声明已同步' : '公共 SDK 与消息插件声明一致');
