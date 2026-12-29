// Start inside the input event, excluding Playwright's actionability waits.
// Sample the frame after the popup is opaque and its entrance animation has ended.
export async function openingTime(page, trigger, selector, clickOptions, action = 'click') {
  await trigger.evaluate(
    (el, { selector, event }) => {
      el.addEventListener(
        event,
        () => {
          const start = performance.now();
          window.botOpening = new Promise((resolve, reject) => {
            const sample = () => {
              const popup = document.querySelector(selector);
              const rect = popup?.getBoundingClientRect();
              if (
                rect?.width &&
                rect.height &&
                popup.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + Math.min(rect.height, 16) / 2)) &&
                getComputedStyle(popup).opacity === '1' &&
                !popup.getAnimations().some((animation) => animation.playState === 'running')
              ) {
                requestAnimationFrame(() => resolve(Math.round(performance.now() - start)));
              } else if (performance.now() - start > 2000) reject(new Error('Popup did not finish opening: ' + selector));
              else requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          });
        },
        { once: true },
      );
    },
    { selector, event: action === 'hover' ? 'pointerover' : 'pointerdown' },
  );
  if (action === 'hover') await trigger.hover();
  else await trigger.click(clickOptions);
  return page.evaluate(() => window.botOpening);
}
