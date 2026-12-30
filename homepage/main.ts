function get<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw Error('Missing element ' + selector);
  return el;
}
const all = <T extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
const nav = get('#nav');
const menu = get<HTMLButtonElement>('#menu');
function showMenu(open: boolean) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
  nav.classList.toggle('open', open);
}
menu.addEventListener('click', (event) => {
  const open = menu.getAttribute('aria-expanded') !== 'true';
  showMenu(open);
  if (open && !event.detail) get('a', nav).focus();
});
document.addEventListener('focusin', (event) => {
  if (event.target instanceof Node && !nav.contains(event.target) && !menu.contains(event.target)) showMenu(false);
});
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
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? buttons.length - 1
            : (i + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
      select(next);
    });
  });
  return select;
}

const panels = all('[data-panel]');
const showFeature = bindGroup('[data-scene]', (index) => {
  panels.forEach((panel, i) => {
    panel.hidden = i !== index;
  });
});
showFeature(0);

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

// MacIntel is also reported by Apple silicon. Visitors choose their own architecture.
const ua = navigator.userAgent;
const mobile = /Android|iPhone|iPad|iPod/.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
const os = mobile ? '' : /Macintosh/.test(ua) ? 'darwin' : /Windows/.test(ua) ? 'windows' : /Linux/.test(ua) ? 'linux' : '';
const quick = get<HTMLAnchorElement>('#quick');
if (os && document.querySelector('[data-os="' + os + '"]')) {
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

const hero = get('.hero');
const skyline = get('.skyline');
const stars = get('.constellation');
const motionButton = get<HTMLButtonElement>('#motion');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function resetPerspective() {
  skyline.style.removeProperty('--dx');
  skyline.style.removeProperty('--dy');
}
function followPointer(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  const bounds = hero.getBoundingClientRect();
  skyline.style.setProperty('--dx', (0.5 - (event.clientX - bounds.left) / bounds.width) * 24 + 'px');
  skyline.style.setProperty('--dy', (0.5 - (event.clientY - bounds.top) / bounds.height) * 14 + 'px');
}
function setMotion(enabled: boolean) {
  document.documentElement.classList.toggle('motion', enabled);
  motionButton.title = enabled ? '暂停动效' : '开启动效';
  motionButton.setAttribute('aria-label', motionButton.title);
  get('use', motionButton).setAttribute('href', enabled ? '#pause' : '#play');
  stars.replaceChildren();
  if (!enabled) {
    hero.removeEventListener('pointermove', followPointer);
    resetPerspective();
    return;
  }
  hero.addEventListener('pointermove', followPointer);
  for (let i = 0; i < 36; i++) {
    const point = document.createElement('i');
    point.style.left = ((i * 37.41) % 100) + '%';
    point.style.top = ((i * 13.73) % 37) + '%';
    point.style.animationDelay = -(i % 11) * 0.47 + 's';
    stars.append(point);
  }
}
hero.addEventListener('pointerleave', resetPerspective);
motionButton.addEventListener('click', () => setMotion(!document.documentElement.classList.contains('motion')));
reducedMotion.addEventListener('change', () => setMotion(!reducedMotion.matches));
setMotion(!reducedMotion.matches);
motionButton.hidden = false;
document.documentElement.classList.add('interactive');

const visibility = new IntersectionObserver((entries) => {
  for (const entry of entries) entry.target.classList.toggle('offscreen', !entry.isIntersecting);
});
visibility.observe(hero);
visibility.observe(get('.diagram'));
