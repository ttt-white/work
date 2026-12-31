import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

function fixture(worker = false) {
  if (window !== window.top) return;
  const base = window.mygo.callWith;
  const models = [
    { agent: 'pi', value: 'mock/one', label: '模型一 · Mock', default: true, efforts: ['low', 'high', 'xhigh'] },
    { agent: 'pi', value: 'mock/two', label: '模型二 · Mock', efforts: ['high', 'xhigh'] },
    { agent: 'claude', value: 'claude-test', label: 'Claude 测试', default: true, efforts: ['high'], defaultEffort: 'high' },
  ];
  const manifest = {
    key: 'local.model-picker',
    hash: 'picker-v1',
    name: '选模测试',
    version: '1.0.0',
    execution: 'sandboxed-ui',
    capabilities: ['worklog:manage', 'workspace:read'],
    problems: [],
    images: [],
    tasks: [],
    kinds: ['panels', 'leftSidebar'],
    items: [
      { kind: 'panels', id: 'picker', title: '选模测试', entry: 'panel.html', frame: 'iframe', leftSidebarTitle: '选模测试' },
    ],
  };
  if (worker) {
    manifest.execution = 'trusted-worker';
    manifest.main = 'worker.mjs';
    manifest.capabilities = ['storage:own', 'agent:launch'];
    manifest.items.push({
      kind: 'panels',
      id: 'react',
      title: 'React 选模',
      entry: 'page.mjs',
      frame: 'react',
      leftSidebarTitle: 'React 选模',
    });
  }
  // Both test entries run exactly the same plugin handler, including abort.
  async function pick(work, button) {
    const output = button.nextElementSibling;
    const controller = new AbortController();
    window.cancelPick = () => controller.abort();
    output.textContent = '等待选择';
    const reply = await work.host.request(
      {
        id: 'pick',
        method: 'model.pick',
        params: { agent: 'pi', model: 'mock/one', anchor: button.getBoundingClientRect().toJSON() },
      },
      { signal: controller.signal },
    );
    output.textContent = reply.ok ? JSON.stringify(reply.result) : reply.error.code + ': ' + reply.error.message;
  }
  window.modelCalls = [];
  const html =
    '<button id="pick" style="width:250px;margin:20px">选择模型</button>' +
    '<button id="project" style="display:block;width:250px;margin:20px">左侧工作区</button><output></output><script>' +
    'let selected={agent:"pi",model:"mock/one"};' +
    'document.querySelector("button").onclick=async(e)=>{' +
    'try{const result=await work.host.call("model.pick",{...selected,anchor:e.currentTarget.getBoundingClientRect().toJSON()});' +
    'if(result)selected=result;document.querySelector("output").textContent=JSON.stringify(result)}' +
    'catch(e){document.querySelector("output").textContent=e.message}};' +
    'document.querySelector("#project").onclick=(e)=>work.host.call("work.openProjectPicker",{anchor:e.currentTarget.getBoundingClientRect().toJSON()});' +
    '<' +
    '/script>';
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.Catalog') return { models, unavailable: [] };
    if (!method.startsWith('PluginService.')) return base(method, args, opts);
    if (method === 'PluginService.List')
      return {
        project: '/alpha',
        identity: 'alpha',
        epoch: '1',
        logs: [],
        catalogs: [],
        bundles: [],
        selected: {},
        installed: [
          {
            current: { manifest, source: { kind: 'folder', path: '/virtual/picker' } },
            enabled: true,
            trusted: worker,
            running: worker,
            reactTrustHash: worker ? manifest.hash : '',
            settings: {},
            grants: [],
            worklogSince: worker ? 0 : 1,
          },
        ],
      };
    if (method === 'PluginService.Asset')
      return worker
        ? '<button id="pick">选择模型</button><output id="picked"></output><script>const b=document.querySelector("button");b.disabled=!work.host.has("model.pick");b.onclick=()=>(' +
            pick +
            ')(work,b);</script>'
        : html;
    if (method === 'PluginService.Methods') return worker ? ['model.list', 'model.begin', 'model.generate'] : ['worklog.models'];
    if (method === 'PluginService.ReactPanel' && worker)
      return {
        source:
          'export default function({React}){const h=React.createElement;return{Component:({work})=>h(React.Fragment,null,' +
          'h("button",{id:"pick",disabled:!work.host.has("model.pick")||work.host.has("model.generate"),onClick:e=>(' +
          pick +
          ')(work,e.currentTarget)},"选择模型"),' +
          'h("output",{id:"picked"}))}}',
        methods: ['model.list'],
      };
    if (method === 'PluginService.FrameCall') {
      window.modelCalls.push(args[3]);
      if (args[3] !== (worker ? 'model.list' : 'worklog.models')) throw new Error('Unexpected model execution');
      if (window.pauseList) {
        window.pauseList = false;
        window.listSignal = opts.signal;
        await new Promise((resolve) => (window.resumeList = resolve));
      }
      if (window.emptyList) return '[]';
      return JSON.stringify(models.map((m) => ({ ...m, model: m.value })));
    }
    return '';
  };
}

for (const entry of ['picker', 'react'])
  test((entry === 'picker' ? 'iframe' : 'React') + ' · 选模、取消和重新打开；模型失效或列表迟到时不交付旧结果', async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content: 'if(window===window.top){(' + desktop + ')({theme:"light",agent:"pi"});(' + fixture + ')(true)}',
    });
    await page.goto(url);
    const rail = page.locator('[data-app-rail-item="panel:local.model-picker/' + entry + '"]');
    await rail.click();
    const panel = entry === 'picker' ? page.frameLocator('#plugin-page iframe') : page.locator('#plugin-page');
    const trigger = panel.locator('#pick');
    const menu = page.locator('[data-agent-launch-picker]');
    const result = (text) => panel.getByText(text, { exact: true }).waitFor();
    const selectClaude = async () => {
      const search = menu.getByRole('combobox');
      await search.fill('Claude 测试');
      await search.press('Enter');
    };
    await trigger.click();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await result('null');
    await trigger.click();
    await selectClaude();
    await result(JSON.stringify({ agent: 'claude', model: 'claude-test', effort: 'high' }));

    await trigger.click();
    await menu.waitFor();
    await page.evaluate(() => (window.emptyList = true));
    await selectClaude();
    await result('FAILED: 所选模型已不可用，请重新选择');
    await trigger.click();
    await result('FAILED: 暂无可用模型，请在 Work 中配置并登录智能体');

    for (const hide of [false, true]) {
      await page.evaluate(() => {
        window.emptyList = false;
        window.pauseList = true;
        window.resumeList = null;
      });
      await trigger.click();
      await page.waitForFunction(() => !!window.resumeList);
      if (hide) {
        await page.locator('[data-app-rail-item="workspaces"]').click();
        await rail.click();
      } else await trigger.evaluate((button) => button.ownerDocument.defaultView.cancelPick());
      await page.waitForFunction(() => window.listSignal.aborted);
      await page.evaluate(() => window.resumeList());
      await result('CANCELLED: 请求已取消');
      assert.equal(await menu.count(), 0);
    }
    await trigger.click();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await result('null');
    assert.deepEqual(await page.evaluate(() => [...new Set(window.modelCalls)]), ['model.list']);
  });

for (const theme of ['light', 'dark'])
  test(theme + ' · 插件调用 Work 共用智能体、模型和推理强度浮层', async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content: 'if(window===window.top){(' + desktop + ')(' + JSON.stringify({ theme, agent: 'pi' }) + ');(' + fixture + ')()}',
    });
    await page.goto(url);
    await page.locator('[data-app-rail-item="panel:local.model-picker/picker"]').click();
    const frame = page.frameLocator('#plugin-page iframe');
    const trigger = frame.getByRole('button', { name: '选择模型' });
    const menu = page.locator('[data-agent-launch-picker]');
    await trigger.click();
    await menu.waitFor();
    assert.equal(await menu.getByRole('tab').count(), 2);
    assert.equal(await frame.locator('[data-agent-launch-picker]').count(), 0);
    const box = await menu.boundingBox();
    const anchor = await trigger.boundingBox();
    assert(box.x >= 0 && box.y >= 0 && box.width >= 500);
    assert(Math.abs(box.x - anchor.x) < 12, '宿主浮层应对齐 iframe 内的触发按钮');
    await menu.getByText('模型二 · Mock', { exact: true }).click();
    await menu.getByRole('button', { name: '极高', exact: true }).click();
    assert.equal(await menu.getByRole('button', { name: '极高', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.screenshot({ path: '/tmp/work-model-picker-' + theme + '.png' });
    await page.keyboard.press('Escape');
    await frame.getByText(JSON.stringify({ agent: 'pi', model: 'mock/two', effort: 'xhigh' }), { exact: true }).waitFor();
    await trigger.click();
    const search = menu.getByRole('combobox');
    await search.fill('Claude 测试');
    await search.press('Enter');
    await frame.getByText(JSON.stringify({ agent: 'claude', model: 'claude-test', effort: 'high' }), { exact: true }).waitFor();
    await trigger.click();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await frame.getByText('null', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => [...new Set(window.modelCalls)]), ['worklog.models']);
    const projectTrigger = frame.getByRole('button', { name: '左侧工作区' });
    const projects = page.locator('[data-plugin-project-picker]');
    await projectTrigger.click();
    await projects.waitFor();
    const projectAnchor = await projectTrigger.boundingBox();
    await page.waitForFunction((anchor) => {
      const box = document.querySelector('[data-plugin-project-picker]')?.getBoundingClientRect();
      return box && Math.abs(box.x - anchor.x) <= 1 && Math.abs(box.y - anchor.y - anchor.height - 4) <= 1;
    }, projectAnchor);
    const projectBox = await projects.boundingBox();
    assert(Math.abs(projectBox.x - projectAnchor.x) <= 1);
    assert(Math.abs(projectBox.y - projectAnchor.y - projectAnchor.height - 4) <= 1);
    // A host navigation can replace the target while the iframe menu is open.
    await page.locator('[data-app-rail-item="workspaces"]').evaluate((button) => button.click());
    await projects.waitFor({ state: 'hidden' });
    await page.locator('[data-app-rail-item="panel:local.model-picker/picker"]').click();
    await projectTrigger.waitFor();
    assert.equal(await projects.count(), 0, '返回缓存插件页时不应重新打开旧菜单');
  });
