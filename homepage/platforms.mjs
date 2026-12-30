// Render every download as a real link, including when JavaScript is disabled.
export function renderPlatforms(links) {
  return [
    ['darwin', 'macOS', 'mac', 'macOS 13 或更高版本', 'DMG', 'Apple 芯片', 'Intel'],
    ['windows', 'Windows', 'win', 'Windows 10 1809+ / 11 · WebView2', 'EXE', 'ARM64', 'x64'],
    ['linux', 'Linux', 'terminal', 'GTK 4.14+ · WebKitGTK 6.0', 'TAR.GZ', 'ARM64', 'x64'],
  ]
    .filter(([os]) => links['desktop.' + os + '-arm64'] || links['desktop.' + os + '-amd64'])
    .map(([os, title, icon, requirements, format, arm, x64]) => {
      const rows = (kind) =>
        (os === 'darwin' ? ['arm64', 'amd64'] : ['amd64', 'arm64'])
          .filter((arch) => links[kind + '.' + os + '-' + arch])
          .map((arch) => {
            const name = arch === 'arm64' ? arm : x64;
            const href = links[kind + '.' + os + '-' + arch];
            const extension = kind === 'cli' ? 'ZIP' : format;
            const product = kind === 'cli' ? '命令行工具' : '桌面应用';
            const label = `下载 ${title} ${product} ${name} ${extension}`;
            return `<a href="${href}" aria-label="${label}"><span>${name}</span> <em>${extension}</em><svg><use href="#download"/></svg></a>`;
          })
          .join('');
      return `<article data-os="${os}">
        <div class="platform-name"><svg><use href="#${icon}"/></svg><h3>${title}</h3></div>
        <div data-mode="desktop"><p>${requirements}</p>${rows('desktop')}</div>
        <div data-mode="cli"><p>Work CLI · 需要本机桌面服务</p>${rows('cli')}</div>
      </article>`;
    })
    .join('');
}
