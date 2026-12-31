export function focusPaneComposer(groupId?: string) {
  requestAnimationFrame(() => {
    document
      .querySelector(groupId ? `[data-tab-group-id="${CSS.escape(groupId)}"]` : '[data-tab-group-id][data-active-group]')
      ?.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')
      ?.focus({ preventScroll: true });
  });
}
