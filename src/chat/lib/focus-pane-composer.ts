export function focusPaneComposer(groupId: string) {
  requestAnimationFrame(() => {
    document
      .querySelector(`[data-tab-group-id="${CSS.escape(groupId)}"]`)
      ?.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')
      ?.focus({ preventScroll: true });
  });
}
