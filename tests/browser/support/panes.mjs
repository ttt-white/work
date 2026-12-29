export const activePane = (page) => page.locator('[data-tab-group-id][data-active-group]');
export async function paneMenu(page, pane = activePane(page)) {
  await pane.getByRole('button', { name: '窗格操作', exact: true }).click();
  const menu = page.locator('[role="menu"][aria-label="窗格菜单"]');
  await menu.waitFor();
  return menu;
}
export async function newChat(page) {
  await (await paneMenu(page)).locator('[data-chat-header-action="new-chat"]').click();
}
export async function newTab(page) {
  await (await paneMenu(page)).locator('[data-pane-menu-item="new"]').click();
}
export async function splitPane(page, direction = 'right') {
  const menu = await paneMenu(page);
  await menu.getByRole('menuitem', { name: '分屏', exact: true }).hover();
  await page.getByRole('menuitem', { name: direction === 'right' ? /向右拆分/ : /向下拆分/ }).click();
}
