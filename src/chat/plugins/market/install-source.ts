import { source } from '../model.ts';

export function repositoryInput(input: string) {
  return input.trim().replace(/^git@([A-Za-z0-9][\w.-]*):([^/].*)$/, 'ssh://git@$1/$2');
}

// A GitHub release/tree link or repository[#branch|tag|commit]. The host
// validates the resolved tree and pins the commit before it offers Install.
export function gitInstallSource(input: string) {
  let raw = repositoryInput(input);
  if (/^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(raw)) raw = 'https://github.com/' + raw;
  const ssh = raw.startsWith('ssh://git@');
  if (!ssh && !raw.startsWith('https://')) throw new Error('请输入 HTTPS 或 SSH Git 仓库地址');
  const url = new URL(raw);
  if ((ssh ? url.username !== 'git' : !!url.username) || url.password || url.search || /(^|\/)\.{1,2}(\/|$)|\\|%2e/i.test(raw))
    throw new Error('请移除 URL 中的凭据、查询参数和相对路径');
  let ref = decodeURIComponent(url.hash.slice(1)),
    path = '';
  url.hash = '';
  if (url.hostname === 'github.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2) throw new Error('请输入仓库 URL');
    url.pathname = '/' + parts.slice(0, 2).join('/');
    if (parts[2] === 'tree' && parts[3] && !ref) {
      ref = decodeURIComponent(parts[3]);
      path = parts.slice(4).map(decodeURIComponent).join('/');
    } else if (parts[2] === 'releases' && parts[3] === 'tag' && parts[4] && !ref)
      ref = decodeURIComponent(parts.slice(4).join('/'));
    else if (parts.length > 2) throw new Error('请使用仓库、发行版、标签或插件目录链接');
  }
  return source('git', url.href.replace(/\/$/, ''), ref, path);
}
