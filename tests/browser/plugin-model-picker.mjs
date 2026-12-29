import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

function fixture() {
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
            trusted: false,
            running: false,
            settings: {},
            grants: [],
            worklogSince: 1,
          },
        ],
      };
    if (method === 'PluginService.Asset') return html;
    if (method === 'PluginService.Methods') return ['worklog.models'];
    if (method === 'PluginService.FrameCall') {
      window.modelCalls.push(args[3]);
      if (args[3] !== 'worklog.models') throw new Error('Unexpected model execution');
      return JSON.stringify(models.map((m) => ({ ...m, model: m.value })));
    }
    return '';
  };
}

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
