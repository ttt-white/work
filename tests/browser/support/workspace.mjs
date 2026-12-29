// A folder toggles its children. Only a worktree card opens on a plain click.
export async function openWorkspace(page, name) {
  const row = page.locator('[data-sidebar-row-path="/' + name + '"]');
  if (await row.getAttribute('data-worktree-card-surface')) {
    await row.click();
    return;
  }
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '打开工作区', exact: true }).click();
}
