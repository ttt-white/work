import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Opt in with WORK_POPUP_AUDIT_DIR. Observe real production UI interactions
// without replacing timers, DOM APIs, focus handling or component state.
export async function auditPopups(page, t) {
  const directory = process.env.WORK_POPUP_AUDIT_DIR;
  if (!directory) return;
  const records = [];
  await page.exposeFunction('__workPopupAudit', (record) => records.push(record));
  await page.addInitScript(() => {
    const selector = [
      '[data-slot=dropdown-menu-content]',
      '[data-slot=dropdown-menu-sub-content]',
      '[data-slot=popover-content]',
      '[data-slot=select-content]',
      '.tab-context-menu',
      '[data-agent-launch-picker]',
      '[data-plugin-project-picker]',
      '[role=menu][data-state]',
      '[role=listbox][data-state]',
    ].join(',');
    let input = { at: performance.now(), label: 'initial render', event: 'initial' };
    const label = (el) =>
      el?.getAttribute('aria-label') ||
      el?.getAttribute('title') ||
      el?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 90) ||
      el?.tagName ||
      '';
    const mark = (event) => {
      if (event.type === 'keydown' && !['Enter', ' ', 'ArrowDown', 'ArrowRight'].includes(event.key)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.type === 'pointerover' && !target?.closest('[role=menuitem][aria-haspopup=menu]')) return;
      input = {
        at: performance.now(),
        label: label(target?.closest('button, [role=menuitem], [role=combobox], [role=option]') ?? target),
        event: event.type,
      };
    };
    for (const event of ['pointerdown', 'contextmenu', 'keydown', 'pointerover']) document.addEventListener(event, mark, true);
    const seen = new WeakSet();
    const pending = new Map();
    let frame = 0;
    const sample = () => {
      frame = 0;
      for (const [popup, entry] of pending) {
        if (!popup.isConnected || popup.dataset.state === 'closed' || performance.now() - entry.mounted > 2500) {
          pending.delete(popup);
          continue;
        }
        const rect = popup.getBoundingClientRect();
        const style = getComputedStyle(popup);
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + Math.min(16, rect.height) / 2);
        if (!rect.width || !rect.height || style.opacity !== '1' || !popup.contains(hit)) continue;
        if (popup.getAnimations().some((animation) => animation.playState === 'running')) continue;
        pending.delete(popup);
        const ready = performance.now();
        void window.__workPopupAudit({
          trigger: entry.input.label,
          event: entry.input.event,
          popup: label(popup),
          kind: popup.dataset.slot ?? popup.getAttribute('role') ?? 'picker',
          inputMs: Math.round(ready - entry.input.at),
          mountMs: Math.round(ready - entry.mounted),
          items: popup.querySelectorAll('[role=menuitem], [role=menuitemradio], [role=option]').length,
          animation: style.animationName,
          backdrop: style.backdropFilter ?? style.webkitBackdropFilter,
          locked: document.body.style.pointerEvents === 'none' || document.body.hasAttribute('data-scroll-locked'),
          frame: window === window.top ? 'host' : 'iframe',
        });
      }
      if (pending.size) frame = requestAnimationFrame(sample);
    };
    const add = (popup) => {
      if (seen.has(popup) || popup.closest('[data-slot=dialog-content]') === popup) return;
      // Some pickers mark the same surface inside a PopoverContent. Count once.
      if (popup.parentElement?.closest(selector)) return;
      seen.add(popup);
      pending.set(popup, { mounted: performance.now(), input });
      if (!frame) frame = requestAnimationFrame(sample);
    };
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches(selector)) add(node);
          node.querySelectorAll(selector).forEach(add);
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  t.after(async () => {
    await mkdir(directory, { recursive: true });
    const name = t.name.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 100);
    await writeFile(join(directory, process.pid + '-' + name + '.json'), JSON.stringify({ test: t.name, records }, null, 2));
  });
}
