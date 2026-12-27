export function desktop({ theme, agent, leftSidebarView, explorerSide }) {
  localStorage.setItem('work-shell-preferences', JSON.stringify({ theme, defaultAgent: agent, leftSidebarView, explorerSide }));
  const recent = ['alpha', 'beta', 'gamma'].map((name) => ({ name, path: '/' + name, branch: 'main' }));
  let current = recent[0];
  const snapshot = () => ({ ...current, recent, files: ['main.ts'], branches: [], changes: [], detached: false });
  window.requests = [];
  window.selections = [];
  window.mygo = {
    on: () => () => {},
    channel: (listener) => ({ listener }),
    async callWith(method, args) {
      switch (method.replace('AppService.', '')) {
        case 'SelectWorkspace':
        case 'SelectWorkspaceAtRef':
          if(args[0]==='')return snapshot();
          window.selections.push(args[0]);
          if (args[0] === window.unavailablePath) throw new Error('工作区离线');
          if (window.delaySelection)
            await new Promise((resolve) => {
              window.selectNow = resolve;
            });
          current = recent.find((row) => row.path === args[0]);
          return snapshot();
        case 'Workspace':
        case 'WorkspaceDetails':
          return snapshot();
        case 'SourceControlComparison':
          return {
            base: 'main', defaultBase: 'main', head: 'a', mergeBase: 'a',
            ahead: 0, behind: 0, entries: [], tracked: [], branchHistory: false,
          };
        case 'DesktopResources':
          return { sessions: [], app: [], capacity: 1, observedAt: Date.now(), warning: '' };
        case 'ProjectLocation':
          return { createParent: '/examples', cloneParent: '/examples', gitAvailable: true, enclosingRepo: '' };
        case 'ListAutomations':
          return { automations: [], runs: [], warning: '' };
        case 'ListWorktrees':
          return {
            repositoryPath: args[0],
            rootPath: args[0],
            branches: [],
            worktrees: [
              { id: args[0].slice(1), path: args[0], primary: true, name: 'main', branch: 'main', status: 'in-progress' },
            ],
          };
        case 'WorkspaceColumns':
          return [{ id: 'in-progress', label: '进行中' }];
        case 'Catalog':
          return {
            models: [agent, 'claude'].map((id) => ({
              agent: id,
              label: id,
              value: id,
              default: true,
              efforts: ['high'],
              defaultEffort: 'high',
            })),
            unavailable: [],
          };
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        case 'SlashCommands':
          return {
            agent,
            commands: [],
            skills: [
              ...['orchestration', 'work-pets:create_pet', 'audit'].map((name) => ({
                name,
                scope: 'repo',
                description: name,
                reported: true,
                path: '/skills/' + name + '/SKILL.md',
              })),
              { name: 'audit', scope: 'home', description: '个人检查', reported: true, path: '/home/audit/SKILL.md' },
            ],
          };
        case 'Chat':
          window.requests.push(args[0]);
          if ((args[0].displayPrompt ?? args[0].prompt) === '等待')
            await new Promise((resolve) => {
              window.finishTurn = resolve;
            });
          args[1].listener({ delta: '完成' });
          return { usage: { tokens: 20, window: 32000 } };
        default:
          return [];
      }
    },
  };
}
