import { useMemo } from 'react';
import { useShellFields } from '../../../store';
import { projectNameFor, projectRows, type sidebarPreferences, type SidebarRow } from './sidebar-projects';
import { useSessionArchive } from '../../chat/lib/use-session-archive';
import type { WorktreeCatalog } from '../../workspace/lib/use-worktree-catalog';
import type { BoardCard } from '../../workspace/lib/workspace-board';

// Both the workspace sidebar and Work's plugin project picker use the same
// registered repositories, aliases, hidden projects and ordering preferences.
export function useSidebarProjects(catalog: WorktreeCatalog, layout: ReturnType<typeof sidebarPreferences>) {
  const { shell } = useShellFields('workspace', 'sessionHistory', 'workspaceActivity');
  const { workspace } = shell;
  const { projectMeta } = catalog;
  const { order: projectOrder, view } = layout;
  const projectName = workspace.path
    ? projectMeta[workspace.path]?.displayName || projectNameFor(workspace.path, workspace.recent)
    : '';

  const projects = useMemo(() => {
    const rows = workspace.recent.map((project) => ({
      path: project.path,
      name: projectMeta[project.path]?.displayName || project.name,
      branch: project.path === workspace.path ? workspace.branch : project.branch,
    }));
    if (workspace.path && !rows.some((row) => row.path === workspace.path)) {
      rows.unshift({ path: workspace.path, name: projectName, branch: workspace.branch });
    }
    return rows;
  }, [projectMeta, projectName, workspace.branch, workspace.path, workspace.recent]);

  const { archived, setArchived } = useSessionArchive();
  const latestByProject = useMemo(() => {
    const times = new Map<string, number>();
    for (const session of shell.sessionHistory) {
      const path = session.projectPath;
      if (path && !archived.has(session.id)) times.set(path, Math.max(times.get(path) ?? 0, session.updatedAt));
    }
    return times;
  }, [shell.sessionHistory, archived]);

  const rowsByProject = useMemo(() => {
    const cardsByRepository = new Map<string, BoardCard[]>();
    for (const card of catalog.cards) {
      const members = cardsByRepository.get(card.repository.path) ?? [];
      members.push(card);
      cardsByRepository.set(card.repository.path, members);
    }
    const rows = new Map<string, SidebarRow[]>();
    for (const project of projects) {
      const root = catalog.byPath.get(project.path);
      if (root && root.repository.path !== project.path) continue;
      rows.set(project.path, projectRows(project, root, cardsByRepository.get(project.path) ?? [], '', {}));
    }
    return rows;
  }, [catalog.byPath, catalog.cards, projects]);
  const repositories = useMemo(() => projects.filter((p) => rowsByProject.has(p.path)), [projects, rowsByProject]);
  const sortedProjects = useMemo(() => {
    const visible = repositories.filter((project) => !projectMeta[project.path]?.hidden);
    if (view.projectOrder === 'recent') {
      const latest = new Map<string, number>();
      for (const [path, rows] of rowsByProject) {
        let time = 0;
        for (const row of rows)
          time = Math.max(time, shell.workspaceActivity.get(row.path)?.visited ?? 0, latestByProject.get(row.path) ?? 0);
        latest.set(path, time);
      }
      return visible.sort((a, b) => (latest.get(b.path) ?? 0) - (latest.get(a.path) ?? 0));
    }
    const ranks = new Map(projectOrder.map((id, index) => [id, index]));
    return visible.sort((a, b) => (ranks.get(a.path) ?? ranks.size) - (ranks.get(b.path) ?? ranks.size));
  }, [projectOrder, repositories, rowsByProject, shell.workspaceActivity, latestByProject, view.projectOrder, projectMeta]);
  return { projects, rowsByProject, repositories, sortedProjects, latestByProject, archived, setArchived };
}
