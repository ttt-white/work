import { newTab, splitPane } from '../support/panes.mjs';
import assert from 'node:assert/strict';
import definitions from '../../../internal/backend/assets/data/agent_specs.json' with { type: 'json' };
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

function desktop({ ids, overrides = {} }) {
  const project = { path: '/example/project', name: 'project', branch: 'main' };
  const workspace = { ...project, recent: [project], files: [], changes: [], branches: [], detached: false };
  const models = ['pi', 'claude', 'codex', 'cursor'].map((agent) => ({
    agent,
    value: agent + '-test',
    label: agent + '-test',
    default: true,
    efforts: [],
    defaultEffort: '',
    fast: false,
    contextWindow: 8192,
  }));
  const rows = ids.map((agent) => ({
    agent,
    path: ['pi', 'claude', 'codex'].includes(agent) ? '/usr/local/bin/' + agent : '',
    installMethod: ['pi', 'claude', 'codex'].includes(agent) ? 'native' : '',
    version: agent === 'antigravity' ? '' : agent === 'claude' ? '2.1.348' : '1.2.3',
    latest: agent === 'claude' ? '2.1.358' : '1.2.3',
    updateAvailable: ['claude', 'cursor'].includes(agent),
    updateCommand: agent + ' update',
    updateTarget: 'preview-' + agent,
    manual: false,
    problem: '',
    ...overrides[agent],
  }));
  window.calls = [];
  window.mygo = {
    on: () => () => {},
    channel: (listener) => ({ listener }),
    async callWith(method, args) {
      const key = method.replace('AppService.', '');
      window.calls.push([key, ...args]);
      switch (key) {
        case 'RemoteService.WindowHost':
          return { device: { name: 'Office', os: 'darwin', id: 'host' }, connected: true, via: 'relay' };
        case 'RemoteService.Call': {
          const [name, encoded] = args;
          const result = await window.mygo.callWith(name[0].toUpperCase() + name.slice(1), JSON.parse(encoded));
          return JSON.stringify(result);
        }
        case 'Workspace':
        case 'WorkspaceDetails':
        case 'SelectWorkspace':
          return workspace;
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'ListWorktrees':
          return { repositoryPath: project.path, rootPath: project.path, worktrees: [], branches: [] };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        case 'Catalog':
          return { models, unavailable: ['cursor', 'opencode'] };
        case 'SlashCommands':
          return { agent: args[0], commands: [], skills: [] };
        case 'CheckAgentCLIs':
          return rows.map((row) => (args[0] ? { ...row } : { ...row, latest: '', updateAvailable: false }));
        case 'InstallAgentCLI': {
          if (window.installStartError) {
            window.installStartError = false;
            throw Error('假安装器启动失败');
          }
          window.installPhase = 'installing';
          window.installation = {
            id: 'install-' + window.calls.filter(([name]) => name === key).length,
            agent: args[0],
            method: args[1],
            command: 'fixture installer',
            phase: 'installing',
            problem: '',
          };
          return { ...window.installation };
        }
        case 'GetAgentCLIInstallation': {
          if (!window.installation) return { id: '', agent: '', method: '', command: '', phase: '', problem: '' };
          const status = { ...window.installation, phase: window.installPhase };
          if (status.phase === 'failed') status.problem = '假安装器下载失败';
          if (status.phase === 'succeeded') {
            const row = rows.find((row) => row.agent === status.agent);
            Object.assign(row, {
              path: '/fixture/bin/' + status.agent,
              version: '9.9.9',
              installMethod: status.method,
              manual: true,
              updateCommand: 'fixture update',
            });
            status.cli = { ...row };
          }
          return status;
        }
        case 'CancelAgentCLIInstallation':
          window.installPhase = 'cancelled';
          return;
        case 'UpdateAgentCLI': {
          if (window.noUpgrade) {
            const row = rows.find((r) => r.agent === args[0]);
            return { ...row, latest: row.version, updateAvailable: false };
          }
          if (window.calls.filter(([name]) => name === key).length === 1) throw Error('更新失败，请稍后重试');
          const row = rows.find((r) => r.agent === args[0]);
          row.version = row.latest;
          row.updateAvailable = false;
          return { ...row };
        }
        case 'TerminalStart':
          return { id: 'fake-pty', command: args[0].agent, title: '终端' };
        case 'TerminalAttach':
          if (args[0].startsWith('install-')) args[1].listener(btoa('Fixture downloading 40%\r\n'));
          return new Promise(() => {});
        default:
          return [];
      }
    },
  };
}
async function open(t, remote = false, overrides = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { ids: definitions.map((row) => row.id), overrides });
  await page.goto(
    url + (remote ? '?remote=host&hostOS=' + (typeof remote === 'string' ? remote : 'darwin') + '&hostName=Office' : ''),
  );
  const button = (name) => page.getByRole('button', { name, exact: true });
  const settings = async () => {
    await page.locator('[data-app-rail-item="account"]').click();
    await page.locator('[data-settings-nav="agents"]').click();
    await page.locator('[data-agent-settings="pi"]').waitFor();
    // Detection moves rows between the two lists. Interact after that move so
    // a late result cannot replace an expanded row during a click.
    await page.getByRole('heading', { name: '已安装', exact: true }).waitFor();
  };
  return { page, button, settings };
}

test('CLI 更新显示更高版本，失败可重试，更新成功移除提示', async (t) => {
  const { page, button } = await open(t);
  const indicator = button('CLI 更新，1 个可用');
  await indicator.click();
  const panel = page.getByRole('dialog', { name: 'CLI 更新' });
  assert.match(await panel.innerText(), /Claude Code/);
  assert.match(await panel.innerText(), /→ 2.1.358/);
  if (process.env.AGENT_SHOTS) await page.screenshot({ animations: 'disabled', path: process.env.AGENT_SHOTS + '/update.png' });
  await button('更新 Claude').click();
  await panel.getByText('更新失败，请稍后重试').waitFor();
  await button('更新 Claude').click();
  await indicator.waitFor({ state: 'detached' });
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(([name]) => name === 'UpdateAgentCLI')),
    Array(2).fill(['UpdateAgentCLI', 'claude', '2.1.348', 'preview-claude']),
  );
});

test('重新检查后没有可用更新时清除过期提醒，不显示更新成功', async (t) => {
  const { page, button } = await open(t);
  const indicator = button('CLI 更新，1 个可用');
  await indicator.click();
  await page.evaluate(() => (window.noUpgrade = true));
  await button('更新 Claude').click();
  await indicator.waitFor({ state: 'detached' });
  await page.getByText('Claude 当前没有可用更新', { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/已更新至/).count(), 0);
});

test('远程主机只显示可复制的更新命令，关闭弹窗不会执行更新', async (t) => {
  const { page, button } = await open(t, true);
  await button('CLI 更新，1 个可用').click();
  const panel = page.getByRole('dialog', { name: 'CLI 更新' });
  assert.match(await panel.innerText(), /Office/);
  assert.equal(await button('复制更新命令').getAttribute('title'), 'claude update');
  assert.equal(await button('更新 Claude').count(), 0);
  await button('关闭 CLI 更新').click();
  await panel.waitFor({ state: 'hidden' });
  const calls = await page.evaluate(() => window.calls);
  assert.ok(calls.some(([name, method]) => name === 'RemoteService.Call' && method === 'checkAgentCLIs'));
  assert.ok(!calls.some(([name]) => name === 'UpdateAgentCLI'));
});

test('智能体设置展示扩展列表并将打开方式和权限应用到终端', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  assert.deepEqual(
    await page.locator('[data-agent-settings]').evaluateAll((rows) => rows.map((r) => r.dataset.agentSettings)),
    definitions.map((row) => row.id),
  );
  assert.doesNotMatch(await page.locator('[data-settings-page]').innerText(), /Cursor|Desktop|WorkBuddy/i);
  if (process.env.AGENT_SHOTS) await page.screenshot({ path: process.env.AGENT_SHOTS + '/top.png' });
  await page.getByText('每个智能体自己的 CLI').click();
  await button('按智能体选择').click();
  if (process.env.AGENT_SHOTS) await page.screenshot({ path: process.env.AGENT_SHOTS + '/list.png' });
  await button('Antigravity 详情').click();
  await page.getByText(/antigravity.google\/cli\/install/).waitFor();
  await button('Antigravity 详情').click();
  await page.getByRole('switch', { name: '启用 Codex' }).click();
  await page.getByRole('group', { name: 'Pi 打开方式', exact: true }).getByText('聊天').click();
  await button('Claude 详情').click();
  await page.getByRole('combobox', { name: 'Claude 权限' }).click();
  await page.getByRole('option', { name: '接受编辑' }).click();
  await page.getByRole('textbox', { name: 'Claude 终端启动参数' }).fill('--verbose');
  await button('Claude 更多操作').click();
  await page.getByRole('menuitem', { name: '设为默认智能体' }).click();
  await button('关闭设置').click();
  await page.reload();
  await page.locator('[data-active-group] [data-terminal-status="running"]').waitFor();
  await page.evaluate(() => (window.calls = []));
  await newTab(page);
  const rows = page.locator('[data-agent-launch-row]');
  await rows.first().waitFor();
  assert.deepEqual(await rows.allTextContents(), ['Pi', 'Claude']);
  await button('新建 Claude 智能体').click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'TerminalStart'));
  const request = await page.evaluate(() => window.calls.find(([method]) => method === 'TerminalStart')[1]);
  assert.equal(request.agent, 'claude');
  assert.equal(request.agentArgs, '--verbose --permission-mode acceptEdits');
  assert.equal(request.command, '');
  await newTab(page);
  await rows.filter({ hasText: 'Pi' }).click();
  await page.locator('[data-active-group][data-active-kind="chat"]').waitFor();
});

test('更改默认权限后预览立即更新，重新打开应用仍保留请求批准', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  const permission = page.getByRole('combobox', { name: '新智能体权限', exact: true });
  const preview = page.getByRole('radiogroup', { name: '智能体打开方式' });
  assert.equal(await permission.innerText(), '完全访问');
  await permission.click();
  await page.getByRole('option', { name: '请求批准', exact: true }).click();
  assert.match(await preview.innerText(), /请求批准/);
  await button('Claude 更多操作').click();
  await page.getByRole('menuitem', { name: '设为默认智能体' }).click();
  await button('关闭设置').click();
  await page.reload();
  await button('权限 请求批准').waitFor();
  await settings();
  assert.equal(await permission.innerText(), '请求批准');
  await button('Pi 详情').click();
  await page.getByText(/新聊天仅可读取文件/).waitFor();
});

test('关闭定时检查后仍支持手动刷新 CLI 和模型', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.getByRole('switch', { name: '自动检查 CLI 更新' }).click();
  await button('CLI 更新，1 个可用').waitFor({ state: 'detached' });
  await button('刷新安装状态、版本和模型').click();
  await button('CLI 更新，1 个可用').waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter(([name]) => name === 'CheckAgentCLIs')
        .slice(-2)
        .map((row) => row[1]),
    ),
    [false, true],
  );
});

test('手动选择请求批准后新建的终端不会跳过审批', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.getByRole('combobox', { name: '新智能体权限' }).click();
  await page.getByRole('option', { name: '请求批准', exact: true }).click();
  await page.getByText('每个智能体自己的 CLI').click();
  await button('关闭设置').click();
  await page.reload();
  await page.locator('[data-active-group] [data-terminal-status="running"]').waitFor();
  await page.evaluate(() => (window.calls = []));
  await newTab(page);
  await page.locator('[data-agent-launch-row]').filter({ hasText: 'Claude' }).click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'TerminalStart'));
  const request = await page.evaluate(() => window.calls.find(([method]) => method === 'TerminalStart')[1]);
  assert.equal(request.agent, 'claude');
  assert.equal(request.agentArgs, '--permission-mode default');
});

test('分栏使用单个智能体的终端设置，禁用后不再显示更新提示', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.getByRole('group', { name: 'Claude 打开方式', exact: true }).getByText('CLI').click();
  await button('Claude 更多操作').click();
  await page.getByRole('menuitem', { name: '设为默认智能体' }).click();
  await button('关闭设置').click();
  await splitPane(page);
  await page.locator('[data-split-pane-landing]').getByText('新建 Claude 智能体').click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'TerminalStart'));
  const request = await page.evaluate(() => window.calls.find(([method]) => method === 'TerminalStart')[1]);
  assert.equal(request.agent, 'claude');
  assert.equal(request.agentArgs, '--dangerously-skip-permissions');
  await settings();
  await page.getByRole('switch', { name: '启用 Claude' }).click();
  await button('CLI 更新，1 个可用').waitFor({ state: 'detached' });
  assert.match(await page.getByRole('combobox', { name: '默认智能体', exact: true }).innerText(), /Pi/);
});

test('全部智能体的品牌图标离线可用，并在浅色和深色主题下显示', async (t) => {
  const { page, settings } = await open(t);
  await settings();
  for (const { id } of definitions) {
    const row = page.locator('[data-agent-settings="' + id + '"]');
    const icon = row
      .getByRole('button', { name: new RegExp('详情$') })
      .locator('img, svg')
      .first();
    await icon.waitFor({ state: 'attached' });
    assert.equal(
      await icon.evaluate(async (node) => {
        if (node.tagName.toLowerCase() === 'img') {
          await node.decode();
          return node.naturalWidth > 0;
        }
        return node.querySelectorAll('path').length > 0;
      }),
      true,
      id,
    );
  }
  if (process.env.AGENT_SHOTS) {
    await page.evaluate(() => {
      const gallery = document.createElement('div');
      gallery.id = 'brand-gallery';
      gallery.className = 'bg-background text-foreground';
      Object.assign(gallery.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '10000',
        display: 'grid',
        gridTemplateColumns: 'repeat(5, 1fr)',
        gap: '20px',
        padding: '32px',
      });
      for (const row of document.querySelectorAll('[data-agent-settings]')) {
        const tile = document.createElement('div');
        Object.assign(tile.style, { display: 'flex', alignItems: 'center', gap: '12px' });
        const icon = row.querySelector('button img, button svg').cloneNode(true);
        icon.setAttribute('width', '32');
        icon.setAttribute('height', '32');
        tile.append(
          icon,
          document.createTextNode(
            row
              .querySelector('button')
              .getAttribute('aria-label')
              .replace(/ 详情$/, ''),
          ),
        );
        gallery.append(tile);
      }
      document.body.append(gallery);
    });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => {
        document.documentElement.classList.toggle('dark', theme === 'dark');
        document.documentElement.dataset.theme = theme;
      }, theme);
      await page.screenshot({ path: process.env.AGENT_SHOTS + '/brands-' + theme + '.png' });
    }
  }
});

test('安装面板在 macOS 优先 brew，支持切换和持久保存方式，选择不会伪造安装成功', async (t) => {
  const { page, button, settings } = await open(t, true);
  await settings();
  const row = page.locator('[data-agent-settings="gemini"]');
  await button('Gemini CLI 详情').click();
  const panel = row.getByRole('region', { name: 'Gemini CLI 安装与更新' });
  await panel.getByText('brew install --formula gemini-cli', { exact: true }).waitFor();
  if (process.env.AGENT_SHOTS) await panel.screenshot({ path: process.env.AGENT_SHOTS + '/install-macos.png' });
  await panel.getByRole('radio', { name: 'npm', exact: true }).click();
  await panel.getByText('npm install -g @google/gemini-cli@latest', { exact: true }).waitFor();
  await row.getByRole('button', { name: '安装说明 Gemini CLI', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'InstallAgentCLI').length), 0);
  await page.reload();
  await settings();
  await button('Gemini CLI 详情').click();
  await row.locator('[data-install-command]').getByText('npm install -g @google/gemini-cli@latest', { exact: true }).waitFor();
});

test('Windows 提供 curl 和 npm 选择，更新命令沿用实际 npm 安装渠道', async (t) => {
  const { page, button, settings } = await open(t, 'windows', {
    claude: { installMethod: 'npm', manual: true, updateCommand: 'npm install -g @anthropic-ai/claude-code@latest' },
  });
  await settings();
  await button('Claude 详情').click();
  const panel = page.getByRole('region', { name: 'Claude 安装与更新' });
  await panel.getByRole('radio', { name: 'curl · PowerShell', exact: true }).click();
  assert.match(await panel.locator('[data-install-command]').innerText(), /^curl.exe .*install.ps1.*Invoke-Expression$/);
  assert.equal(await panel.getByRole('radio', { name: /Homebrew/ }).count(), 0);
  assert.equal(await panel.locator('[data-update-command]').innerText(), 'npm install -g @anthropic-ai/claude-code@latest');
  assert.match(await panel.locator('[data-install-command]').innerText(), /^curl.exe /);
  if (process.env.AGENT_SHOTS) await panel.screenshot({ path: process.env.AGENT_SHOTS + '/install-windows.png' });
  await panel.getByRole('radio', { name: 'npm', exact: true }).click();
  await panel
    .locator('[data-install-command]')
    .getByText('npm install -g @anthropic-ai/claude-code@latest', { exact: true })
    .waitFor();
});

test('点击安装直接执行所选渠道，显示进度和日志，收起后仍锁定其他安装，成功后自动检测', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  const row = page.locator('[data-agent-settings="gemini"]');
  await button('Gemini CLI 详情').click();
  await row.getByRole('radio', { name: 'npm', exact: true }).click();
  await row.getByRole('button', { name: '安装 Gemini CLI', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Gemini CLI 安装', exact: true });
  await dialog.getByRole('progressbar', { name: 'Gemini CLI 安装进度' }).waitFor();
  await dialog.locator('.xterm').getByText('Fixture downloading 40%').waitFor();
  if (process.env.AGENT_SHOTS) await dialog.screenshot({ path: process.env.AGENT_SHOTS + '/install-progress.png' });
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'InstallAgentCLI')), [
    ['InstallAgentCLI', 'gemini', 'npm'],
  ]);
  await dialog.getByRole('button', { name: '收起进度', exact: true }).click();
  assert.equal(await button('安装 Hermes').isDisabled(), true);
  if (process.env.AGENT_SHOTS) await page.screenshot({ path: process.env.AGENT_SHOTS + '/install-locked.png' });
  await row.getByRole('button', { name: '查看安装进度 Gemini CLI' }).first().click();
  await dialog.waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'InstallAgentCLI').length), 1);
  await page.evaluate(() => {
    window.installPhase = 'checking';
  });
  await dialog.getByText('正在检测 CLI', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: '停止安装' }).count(), 0);
  await page.evaluate(() => {
    window.installPhase = 'succeeded';
  });
  await dialog.getByText('安装成功', { exact: true }).waitFor();
  await dialog.getByText('9.9.9', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await row.getByText('9.9.9', { exact: true }).waitFor();
  assert.equal(await row.getByRole('button', { name: '安装 Gemini CLI', exact: true }).count(), 0);
  assert.equal(await button('安装 Hermes').isEnabled(), true);
});

test('安装失败可重试，停止后解锁其他安装；关闭设置不会中断安装', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await button('安装 Hermes').click();
  const dialog = page.getByRole('dialog', { name: 'Hermes 安装', exact: true });
  await dialog.getByRole('button', { name: '停止安装' }).waitFor();
  await page.evaluate(() => {
    window.installPhase = 'failed';
  });
  await dialog.getByText('假安装器下载失败').waitFor();
  await dialog.getByRole('button', { name: '重试安装' }).click();
  await dialog.getByRole('button', { name: '停止安装' }).waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'InstallAgentCLI').length), 2);
  await dialog.getByRole('button', { name: '收起进度' }).click();
  await button('关闭设置').click();
  await settings();
  assert.equal(await button('安装 Gemini CLI').isDisabled(), true);
  await page.getByRole('button', { name: '查看安装进度 Hermes' }).first().click();
  await dialog.getByRole('button', { name: '停止安装' }).click();
  await dialog.getByText('安装已停止', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  assert.equal(await button('安装 Gemini CLI').isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: '安装 Hermes', exact: true }).first().isEnabled(), true);
});

test('安装启动失败恢复按钮，其他系统预览和无官方脚本的产品不会直接安装', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.evaluate(() => {
    window.installStartError = true;
  });
  await button('安装 Hermes').click();
  const dialog = page.getByRole('dialog', { name: 'Hermes 安装', exact: true });
  await dialog.getByText('假安装器启动失败').waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  assert.equal(await button('安装 Gemini CLI').isEnabled(), true);
  const row = page.locator('[data-agent-settings="hermes"]');
  await row.getByRole('combobox', { name: 'Hermes 安装系统' }).click();
  await page.getByRole('option', { name: 'Windows', exact: true }).click();
  assert.equal(await row.getByRole('region').getByRole('button', { name: '安装 Hermes', exact: true }).isDisabled(), true);
  await button('安装说明 ZCode').click();
  await page.getByText(/官方暂未发布独立 CLI/).waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'InstallAgentCLI').length), 1);
});
