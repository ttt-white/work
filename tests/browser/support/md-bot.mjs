import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = resolve(
  process.env.WORK_MD_BOT_PACKAGE ?? fileURLToPath(new URL('../../../../../插件/work-md-bot/dist/work-md-bot/', import.meta.url)),
);
export const source = readFileSync(resolve(directory, 'messages.react.js'), 'utf8');

// Only public plugin RPCs are mocked. Render the actual packaged React entry.
export function fixture({ source }) {
  const base = window.mygo.callWith;
  const listeners = new Map();
  window.mygo.on = (name, fn) => {
    const set = listeners.get(name) ?? new Set();
    listeners.set(name, set);
    set.add(fn);
    return () => set.delete(fn);
  };
  const manifest = {
    key: 'local.work-md-bot',
    id: 'work-md-bot',
    name: 'Work MD Bot',
    version: '0.1.0',
    hash: 'md-fixture',
    engine: '>=1.14.0',
    execution: 'trusted-worker',
    main: 'worker.mjs',
    service: { scope: 'application', protocol: 1 },
    capabilities: ['storage:own', 'workspace:read', 'agent:launch', 'notifications:show'],
    problems: [],
    images: [],
    tasks: [],
    kinds: ['panels', 'leftSidebar'],
    items: [
      {
        kind: 'panels',
        id: 'messages',
        title: 'Work MD Bot',
        entry: 'messages.react.js',
        frame: 'react',
        icon: 'work-bot',
        leftSidebarTitle: 'Work MD Bot',
        leftSidebarEntry: 'messages.react.js',
        leftSidebarFrame: 'react',
        defaultEnabled: false,
      },
    ],
  };
  const scope = { projectPath: '/alpha', workspacePath: '/alpha', branch: 'main', identity: 'alpha' };
  const binding = { agent: 'pi', model: 'pi', effort: '' };
  const rules = {
    compiler: '1.1.0',
    digest: 'fixture-digest',
    localBindings: { reviewer: binding },
    documents: [
      { id: 'policy', kind: 'policy', file: 'policy.md', content: '# 测试策略\n所有任务先确认。' },
      { id: 'reviewer', kind: 'role', name: '审阅者', permission: 'read', file: 'reviewer.md', content: '# 审阅者\n只读审阅。' },
      {
        id: 'review',
        kind: 'workflow',
        name: '审阅流程',
        taskType: 'review',
        file: 'review.md',
        content: '# 审阅流程\n人工验收。',
      },
    ],
  };
  const history = [];
  let task;
  const calls = (window.mdCalls = []);
  const notify = () =>
    listeners.get('plugin-signaled')?.forEach((fn) =>
      fn({
        key: manifest.key,
        hash: manifest.hash,
        identity: '',
        epoch: '',
        type: 'panel.post',
        data: JSON.stringify({ event: 'messages.changed', payload: {} }),
      }),
    );
  window.mdTest = { notify };
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.ChooseProject') return base('AppService.Workspace', [], opts);
    if (method === 'AppService.Catalog')
      return { models: [{ agent: 'pi', value: 'pi', label: 'Pi', default: true, efforts: [] }], unavailable: [] };
    if (!method.startsWith('PluginService.')) return base(method, args, opts);
    if (method === 'PluginService.List')
      return {
        project: '/alpha',
        identity: 'alpha',
        epoch: '1',
        installed: [
          {
            current: { manifest, source: { kind: 'folder', path: '/plugin/md' } },
            enabled: true,
            trusted: true,
            reactTrustHash: manifest.hash,
            running: true,
            grants: manifest.capabilities.map((capability) => ({ capability, project: '', identity: '' })),
            settings: {},
            badge: 0,
          },
        ],
        catalogs: [],
        bundles: [],
        logs: [],
        selected: {},
      };
    if (method === 'PluginService.ExecutionPanes') return { panel: 'messages', tasks: [], allocate: false };
    if (method === 'PluginService.ReactPanel') return { source, methods: ['plugin.request', 'model.list'] };
    if (method !== 'PluginService.FrameCall') return '';
    const name = args[3],
      params = JSON.parse(args[4]);
    if (name === 'model.list') return JSON.stringify([{ agent: 'pi', model: 'pi', label: 'Pi' }]);
    if (name !== 'plugin.request') throw Error('unexpected host method ' + name);
    const input = params.input;
    calls.push(input);
    let value;
    switch (input.method) {
      case 'ReadCatalog':
        value = { models: [{ agent: 'pi', value: 'pi', label: 'Pi' }], projects: ['/alpha'] };
        break;
      case 'MDHistory':
        value = history;
        break;
      case 'ListReadyTasks':
        value = task ? [task] : [];
        break;
      case 'MDReadRules':
        value = rules;
        break;
      case 'MDPreview': {
        const draft = structuredClone(input.args[0]);
        draft.scope = scope;
        value = {
          id: 'md_fixture',
          input: draft,
          snapshot: rules,
          nodes: [{ id: 'review', logicalStep: 'review', kind: 'attempt', attempt: 1 }],
          plan: { goal: draft.goal },
          request: {
            concurrency: 1,
            tasks: [
              {
                title: '只读审阅',
                agent: 'pi',
                model: 'pi',
                prompt: '请按 MD 规则审阅。',
                dependsOn: [],
                allowEdits: false,
                verification: { manual: true },
              },
            ],
          },
          runId: '',
        };
        history.unshift(value);
        break;
      }
      case 'MDConfirm':
        history[0].runId = 'run_fixture';
        task = {
          ref: { runId: 'run_fixture', taskId: 'task_review', dispatchId: 'dispatch_review' },
          topicId: 'md_fixture',
          scope,
          createdAt: 1,
          completedAt: 0,
          owner: true,
          unclaimed: false,
          ready: false,
          held: false,
          pauseable: false,
          scheduled: false,
          status: 'verifying',
          index: 0,
          total: 1,
          name: '只读审阅',
          goal: history[0].plan.goal,
          agent: 'pi',
          model: 'pi',
          prompt: '',
          dependsOn: [],
          permission: 'read',
          error: '',
          revision: 1,
          verification: {
            dispatchId: 'dispatch_review',
            version: 'version_fixture',
            revision: 1,
            status: 'waiting_human',
            evidence: [{ check: 'artifact:docs/report.md', passed: true, detail: 'format=markdown; bytes=42' }],
          },
        };
        value = 'run_fixture';
        break;
      case 'MDVerificationDecide':
        task.verification.status = input.args[0].pass ? 'passed' : 'failed';
        task.verification.reason = input.args[0].reason;
        task.verification.revision++;
        task.status = input.args[0].pass ? 'completed' : 'verification_failed';
        task.completedAt = Date.now();
        value = task.verification;
        break;
      case 'MDVerificationRetry':
        task.verification.status = 'waiting_human';
        task.verification.revision++;
        task.status = 'verifying';
        task.completedAt = 0;
        value = task.verification;
        break;
      case 'ControlTask':
        if (input.args[0].action !== 'stopRun') throw Error('unexpected task control');
        task.status = 'cancelled';
        task.completedAt = Date.now();
        value = null;
        break;
      default:
        throw Error('unexpected plugin RPC ' + input.method);
    }
    return JSON.stringify({ output: { value } });
  };
}
