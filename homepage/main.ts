function get<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw Error('Missing element ' + selector);
  return el;
}
const all = <T extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
const menu = get<HTMLButtonElement>('#menu');
function showMenu(open: boolean) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
  get('#nav').classList.toggle('open', open);
}
menu.addEventListener('click', () => showMenu(menu.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('click', (event) => {
  if (event.target instanceof Node && !menu.contains(event.target)) showMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    showMenu(false);
    menu.focus();
  }
});

for (const dialog of all<HTMLDialogElement>('dialog')) {
  dialog.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-close]')) dialog.close();
    else if (event.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
        dialog.close();
    }
  });
}

function bindGroup(selector: string, onChange: (index: number) => void) {
  const buttons = all<HTMLButtonElement>(selector);
  const select = (value: number) => {
    const index = (value + buttons.length) % buttons.length;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
    onChange(index);
  };
  buttons.forEach((button, i) => {
    button.addEventListener('click', () => select(i));
    button.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const next = (i + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
      select(next);
    });
  });
  return select;
}

const shots = all<HTMLImageElement>('[data-shot]');
const lightbox = get<HTMLDialogElement>('#lightbox');
let scene = 0;
function enlarged() {
  const shot = shots[scene];
  if (!shot) return;
  const image = get<HTMLImageElement>('img', lightbox);
  image.alt = shot.alt;
  image.src = shot.src;
  get('.lightbar span').textContent = shot.alt;
}
const showScene = bindGroup('[data-scene]', (index) => {
  scene = index;
  shots.forEach((shot, i) => {
    shot.hidden = i !== index;
  });
  if (lightbox.open) enlarged();
});
get('#zoom').addEventListener('click', () => {
  enlarged();
  lightbox.showModal();
});
for (const button of all('[data-delta]')) button.addEventListener('click', () => showScene(scene + Number(button.dataset.delta)));
lightbox.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') showScene(scene - 1);
  if (event.key === 'ArrowRight') showScene(scene + 1);
});
let start = 0;
get('#zoom').addEventListener(
  'touchstart',
  (event) => {
    start = event.touches[0]?.clientX ?? 0;
  },
  { passive: true },
);
get('#zoom').addEventListener(
  'touchend',
  (event) => {
    const dx = (event.changedTouches[0]?.clientX ?? start) - start;
    if (Math.abs(dx) > 55) {
      if (event.cancelable) event.preventDefault();
      showScene(scene + (dx < 0 ? 1 : -1));
    }
  },
  { passive: false },
);

const phases = [
  ['搜索逻辑', '快捷键', '回归测试', '已拆分为 3 个任务，等待确认'],
  ['feat/search', 'feat/keys', 'test/search', '3 个工作树正在并行开发'],
  ['已通过', '已通过', '已通过', '检查通过，等待你确认合并'],
];
bindGroup('[data-step]', (index) => {
  const phase = phases[index];
  if (!phase) return;
  get('.diagram').dataset.phase = String(index);
  all('.workers span').forEach((item, i) => {
    item.textContent = phase[i] ?? '';
  });
  get('output').textContent = phase[3] ?? '';
});
const switchMode = bindGroup('[data-type]', (index) => {
  const mode = index === 0 ? 'desktop' : 'cli';
  for (const panel of all('[data-mode]')) panel.hidden = panel.dataset.mode !== mode;
  for (const note of all('[data-guide]')) note.hidden = note.dataset.guide !== mode;
});
switchMode(0);

// Do not infer CPU from MacIntel, which is also reported by Apple silicon.
// Always let the visitor select the matching build or browse all packages.
const ua = navigator.userAgent;
const mobile = /Android|iPhone|iPad|iPod/.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
const os = mobile ? '' : /Macintosh/.test(ua) ? 'darwin' : /Windows/.test(ua) ? 'windows' : /Linux/.test(ua) ? 'linux' : '';
const quick = get<HTMLAnchorElement>('#quick');
if (os) {
  const platform = get('[data-os="' + os + '"]');
  const title = get('h3', platform).textContent;
  const chooser = get<HTMLDialogElement>('#chooser');
  get('#chooser-title').textContent = '下载 ' + title + ' 版';
  const pkg = get('[data-mode="desktop"]', platform).cloneNode(true) as HTMLElement;
  pkg.removeAttribute('data-mode');
  get('.options').append(pkg);
  get('span', quick).textContent = '下载 ' + title + ' 版';
  get('use', quick).setAttribute('href', os === 'darwin' ? '#mac' : os === 'windows' ? '#win' : '#download');
  quick.setAttribute('aria-haspopup', 'dialog');
  quick.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    chooser.showModal();
  });
  get('a[data-close]', chooser).addEventListener('click', () => switchMode(0));
}

// A few points of light sit in front of the pre-rendered sky. The desktop
// preview and all links work unchanged with motion disabled.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const sky = get('.constellation');
  for (let i = 0; i < 58; i++) {
    const point = document.createElement('i');
    point.style.left = ((i * 71.79) % 100) + '%';
    point.style.top = ((i * 37.31) % 55) + '%';
    point.style.animationDelay = -(i % 15) * 0.45 + 's';
    if (i % 7 === 0) point.className = 'bright';
    sky.append(point);
  }
}
