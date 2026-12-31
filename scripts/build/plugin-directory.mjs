import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Older plugin checkouts use project slugs instead of the current folder names.
const legacyNames = {
  插件开发包: 'work-plugin',
  文档流程助手: 'work-md-bot',
  研发协作: 'tapd',
  钉钉助手: 'dingtalk',
  接口测试: 'test-api',
  网页自动化测试: 'test-web',
  智能测试助手: 'test-trial',
  本机应用测试: 'test-desktop',
};

export function pluginDirectory(root, name) {
  const current = resolve(root, name);
  if (existsSync(current) || !legacyNames[name]) return current;
  const legacy = resolve(root, legacyNames[name]);
  return existsSync(legacy) ? legacy : current;
}
