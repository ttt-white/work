import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const pluginPath = resolve(
  process.env.WORK_MESSAGES_PACKAGE ?? fileURLToPath(new URL('../../../../../插件/消息/dist/work-messages/', import.meta.url)),
  'messages.react.js',
);
export const source = existsSync(pluginPath) ? readFileSync(pluginPath, 'utf8') : '';
export function fixture({
  source,
  installed,
  tasks = false,
  openIn = 'detail',
  twoTopics = false,
  showcase = false,
  granted = true,
}) {
  const base = window.mygo.callWith;
  const listeners = new Map();
  window.mygo.on = (name, fn) => {
    const set = listeners.get(name) ?? new Set();
    set.add(fn);
    listeners.set(name, set);
    return () => set.delete(fn);
  };
  const profile = {
    id: 'work',
    name: 'Work',
    avatar: '🤖',
    role: '协作助手',
    agent: 'pi',
    model: 'pi',
    effort: '',
    disabled: false,
    revision: 1,
  };
  const conversation = {
    id: 'dm_work',
    kind: 'dm',
    profileId: 'work',
    title: 'Work',
    scope: { projectPath: '', workspacePath: '', identity: '', branch: '' },
    unread: 2,
    preview: '欢迎回来',
    status: 'active',
    updatedAt: Date.now(),
  };
  const messages = [{ seq: 1, receipt: 'one', role: 'bot', body: '插件服务已就绪', link: '', createdAt: Date.now() }];
  const second = { ...conversation, id: 'second-topic', title: '另一个会话', profileId: 'second' };
  const topic = {
    ...conversation,
    id: 'workspace-topic',
    kind: 'topic',
    title: '界面讨论',
    scope: { projectPath: '/alpha', workspacePath: '/alpha', identity: 'alpha', branch: 'main' },
  };
  const secondProfile = { ...profile, id: 'second', name: '另一个会话' };
  if (showcase) {
    conversation.preview = '界面检查已准备好，等待你确认';
    messages.length = 0;
    messages.push(
      {
        seq: 2,
        receipt: 'demo-2',
        role: 'user',
        body: '请检查这次界面调整，保留 Work 原来的布局与交互。',
        link: '',
        createdAt: Date.now(),
      },
      {
        seq: 3,
        receipt: 'demo-3',
        role: 'bot',
        body: '好的，我会沿用原有的会话列表、消息气泡与输入区。\n\n- 检查浅色与深色主题\n- 验证消息引用与会话草稿\n- 汇总需要你确认的操作',
        link: '',
        createdAt: Date.now(),
      },
      {
        seq: 4,
        receipt: 'demo-4',
        role: 'user',
        body: '先检查消息引用和任务审批，修改文件前让我确认。',
        link: '',
        createdAt: Date.now(),
      },
      {
        seq: 5,
        receipt: 'demo-5',
        role: 'bot',
        body: '检查任务已准备好。你可以在右侧查看任务记录，并决定是否允许运行测试。\n\n需要继续处理时，也可以直接回复这条消息。',
        link: '',
        createdAt: Date.now(),
      },
    );
  }
  const prefs = {
    revision: 1,
    reviewPlans: true,
    autoExpand: false,
    openIn,
    proactive: false,
    ai: false,
    brief: false,
    briefTime: '09:00',
    weekdays: true,
    quiet: false,
    quietStart: '22:00',
    quietEnd: '08:00',
    stallMode: 'remind',
    stallMinutes: 30,
    dailyLimit: 3,
    backgroundProfile: 'work',
    rules: '',
    guidance: '',
  };
  const manifest = {
    key: 'local.work-messages',
    id: 'work-messages',
    name: 'Work Bot',
    hash: 'messages-v1',
    version: '0.1.0',
    engine: '>=1.13.0',
    execution: 'trusted-worker',
    main: 'worker.mjs',
    service: { scope: 'application', protocol: 1 },
    capabilities: ['storage:own', 'workspace:read', 'agent:launch', 'chat:read'],
    problems: [],
    images: [],
    tasks: [],
    kinds: ['panels', 'leftSidebar'],
    items: [
      {
        kind: 'panels',
        id: 'messages',
        title: 'Work Bot',
        entry: 'messages.react.js',
        frame: 'react',
        icon: 'work-bot',
        leftSidebarTitle: 'Work Bot',
        leftSidebarEntry: 'messages.react.js',
        leftSidebarFrame: 'react',
        defaultEnabled: false,
      },
    ],
  };
  const ref = { runId: 'run-one', taskId: 'task-one', dispatchId: 'dispatch-one' };
  const task = {
    ref,
    profileId: 'work',
    topicId: 'dm_work',
    name: '检查功能',
    createdAt: Date.now(),
    completedAt: 0,
    scope: { projectPath: '/alpha', workspacePath: '/alpha', identity: 'alpha', branch: 'main' },
    scheduled: false,
    owner: true,
    unclaimed: false,
    ready: false,
    held: false,
    pauseable: false,
    status: 'waiting',
    index: 0,
    total: 1,
    agent: 'pi',
    model: 'pi',
    prompt: '检查功能',
    dependsOn: [],
    permission: 'ask',
    error: '',
    revision: 1,
  };
  const feed = {
    ref,
    text: showcase
      ? '准备检查消息引用与任务审批。\n\n检查范围：浅色 / 深色主题、引用回复、跨页面草稿。运行测试前等待本次授权。'
      : '任务执行记录',
    history: [],
    instructions: [],
    note: '',
    error: '',
    warning: '',
    tools: [],
    files: [],
    exchanges: [
      {
        id: 'approval',
        kind: 'tool',
        question: '是否允许运行测试？',
        answer: '',
        decision: '',
        by: '',
        createdAt: Date.now(),
        answeredAt: 0,
      },
    ],
  };
  window.messagesTest = {
    task,
    feed,
    enableTasks() {
      tasks = true;
      this.notify();
    },
    notify() {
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
    },
  };
  window.messageCalls = [];
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.Catalog')
      return { models: [{ agent: 'pi', value: 'pi', label: 'Pi', default: true, efforts: [] }], unavailable: [] };
    if (!method.startsWith('PluginService.')) return base(method, args, opts);
    if (method === 'PluginService.List')
      return {
        project: '/alpha',
        identity: 'alpha',
        epoch: '1',
        installed: installed
          ? [
              {
                current: { manifest, source: { kind: 'folder', path: '/plugin/messages' } },
                enabled: true,
                trusted: true,
                reactTrustHash: manifest.hash,
                running: true,
                grants: granted
                  ? ['workspace:read', 'chat:read'].map((capability) => ({ capability, project: '', identity: '' }))
                  : [],
                settings: {},
                badge: 2,
              },
            ]
          : [],
        catalogs: [],
        bundles: [],
        logs: [],
        selected: {},
      };
    if (method === 'PluginService.ExecutionPanes') return { panel: 'messages', tasks: [], allocate: false };
    if (method === 'PluginService.ReactPanel') return { source, methods: ['plugin.request', 'model.list'] };
    if (method === 'PluginService.FrameCall') {
      const name = args[3],
        params = JSON.parse(args[4]);
      if (name === 'model.list') return JSON.stringify([{ agent: 'pi', model: 'pi', label: 'Pi' }]);
      if (name !== 'plugin.request') throw Error('unexpected ' + name);
      const input = params.input;
      window.messageCalls.push(input);
      let value;
      switch (input.method) {
        case 'ListConversations':
          value = {
            profiles: twoTopics ? [profile, secondProfile] : [profile],
            conversations:
              input.args[0] && !messages.some((m) => m.body.includes(input.args[0]))
                ? []
                : [conversation, ...(twoTopics ? [second] : [])],
            reviewPlans: prefs.reviewPlans,
            preferences: prefs,
          };
          break;
        case 'ReadCatalog':
          value = { models: [{ agent: 'pi', value: 'pi', label: 'Pi' }], projects: ['/alpha'] };
          break;
        case 'ReadSessions':
          value = [];
          break;
        case 'ReadTopic':
          value = {
            conversation: input.args[0] === topic.id ? topic : input.args[0] === second.id ? second : conversation,
            messages: input.args[0] === second.id ? [] : messages,
            more: false,
            tasks: tasks ? [task] : [],
            followUps: [],
          };
          break;
        case 'OpenMessageTopic':
          value = { conversation: topic, messages: messages.slice(0, 1), more: false, tasks: [], followUps: [] };
          break;
        case 'MarkRead':
          conversation.unread = 0;
          value = null;
          break;
        case 'ListReadyTasks':
          value = tasks ? [task] : [];
          break;
        case 'ReadTaskFeed':
          value = { cursor: 1, rows: [feed] };
          break;
        case 'ReadTaskHistory':
          value = { tasks: [], more: false };
          break;
        case 'ControlTask':
          feed.exchanges.at(-1).answeredAt = Date.now();
          feed.exchanges.at(-1).decision = input.args[0].action;
          value = null;
          break;
        case 'ConfirmPaneReady':
          task.ready = false;
          value = true;
          break;
        case 'ReadDelivery':
          value = {
            delivery: {
              files: [{ path: 'src/example.ts', added: 2, removed: 1, binary: false, existing: false }],
              patch: 'diff --git a/src/example.ts b/src/example.ts\n+ready',
              truncated: false,
            },
            record: {
              warning: '',
              attempts: [{ revision: 1, startedAt: Date.now(), commands: ['pnpm typecheck'], status: 'passed', reason: '' }],
            },
          };
          break;
        case 'BotPreferences':
          value = prefs;
          break;
        case 'SaveBotPreferences':
          Object.assign(prefs, input.args[0]);
          value = prefs;
          break;
        case 'SendMessage':
          if (window.messagesTest.failNextSend) {
            window.messagesTest.failNextSend = false;
            throw Error('模拟发送失败');
          }
          messages.push({
            seq: messages.length + 1,
            role: 'user',
            body: input.args[0].body,
            createdAt: Date.now(),
            link: '',
            quote: input.args[0].replyTo
              ? {
                  seq: input.args[0].replyTo,
                  author: 'Work',
                  body: messages.find((m) => m.seq === input.args[0].replyTo)?.body,
                  createdAt: Date.now(),
                }
              : undefined,
          });
          value = 'dm_work';
          break;
        case 'ReadBotInbox':
        case 'ReadBotInboxIndex':
          value = { entries: [], more: false, preferences: prefs };
          break;
        case 'BotActivity':
          value = { notes: [], notices: [] };
          break;
        default:
          value = null;
      }
      return JSON.stringify({ output: { value } });
    }
    return '';
  };
}
