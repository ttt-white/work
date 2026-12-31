import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function openImage(t, theme = 'light', textOnly = false) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme, agent: 'codex' });
  await page.addInitScript((textOnly) => {
    const original = window.mygo.callWith.bind(window.mygo);
    window.mygo.callWith = async (method, args) => {
      if (textOnly && method.endsWith('.Catalog')) {
        const catalog = await original(method, args);
        for (const model of catalog.models) model.textOnly = true;
        return catalog;
      }
      if (method.endsWith('.SavePreviewImage')) {
        window.saved = args;
        return true;
      }
      if (method.endsWith('.CopyPreviewImage')) {
        window.copied = args[0];
        return;
      }
      if (method.endsWith('.ReadTranscriptImage')) return window.fixture;
      if (method.endsWith('.Chat') && window.imageReply) {
        window.requests.push(args[0]);
        args[1].listener({ delta: window.imageReply });
        return {};
      }
      return original(method, args);
    };
  }, textOnly);
  await page.goto(url);
  const editor = page.locator('[data-active-group] [data-native-chat-dock-pinned] [data-native-chat-prompt-editor]');
  await editor.waitFor();
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 600, 360);
    ctx.fillStyle = '#1579B4';
    ctx.fillRect(120, 72, 360, 216);
    ctx.fillStyle = 'white';
    ctx.fillRect(225, 126, 150, 108);
    window.fixture = canvas.toDataURL();
    return window.fixture;
  });
  const upload = page.locator('[data-active-group] [data-native-chat-dock-pinned] input[type=file]').first();
  const file = { name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(data.split(',')[1], 'base64') };
  await upload.setInputFiles(file);
  const viewer = page.locator('[data-native-chat-media-viewer]');
  const button = (name) => viewer.getByRole('button', { name, exact: true });
  const thumbnail = page.getByRole('button', { name: '查看图片：sample.png', exact: true });
  const surface = viewer.locator('[data-image-surface]');
  const canvas = surface.locator('canvas');
  const point = async (x, y) => {
    const box = await surface.boundingBox();
    return { x: box.x + x * box.width, y: box.y + y * box.height };
  };
  const drag = async (x1, y1, x2, y2) => {
    const a = await point(x1, y1),
      b = await point(x2, y2);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up();
  };
  const pixel = (x, y) => canvas.evaluate((canvas, [x, y]) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data], [x, y]);
  return { page, editor, upload, file, viewer, thumbnail, button, surface, canvas, point, drag, pixel, data };
}

test('标注、区域评论和改尺寸更新原附件，导出和模型接收相同像素', async (t) => {
  const { page, editor, thumbnail, button, viewer, drag, pixel } = await openImage(t);
  await editor.fill('保留原有草稿');
  await thumbnail.click();
  await button('标注').click();
  await drag(0.2, 0.5, 0.8, 0.5);
  assert.deepEqual(await pixel(300, 180), [230, 45, 57, 255]);
  await button('撤销').click();
  assert.deepEqual(await pixel(300, 180), [255, 255, 255, 255]);
  assert.ok(await viewer.evaluate((el) => el.contains(document.activeElement) && !document.activeElement.matches(':disabled')));
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await pixel(300, 180), [230, 45, 57, 255]);
  await button('添加评论').click();
  await drag(0.3, 0.3, 0.65, 0.6);
  const input = viewer.getByLabel('评论内容');
  await input.fill('这一块需要改色');
  await input.press('Enter');
  await viewer.getByRole('group', { name: '图片评论' }).waitFor();
  await button('调整大小').click();
  await viewer.getByLabel('宽（像素）').fill('300');
  assert.equal(await viewer.getByLabel('高（像素）').inputValue(), '180');
  await button('应用尺寸').click();
  await button('保存图片').click();
  await page.waitForFunction(() => window.saved);
  await button('复制图片').click();
  await page.waitForFunction(() => window.copied);
  const [saved, name] = await page.evaluate(() => window.saved);
  assert.equal(name, 'sample-编辑.png');
  assert.equal(await page.evaluate(() => window.copied), saved);
  await viewer.getByLabel('图片说明').fill('请按标记调整');
  await button('更新附件').click();
  await viewer.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看图片：sample-编辑.png' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '移除附件' }).count(), 1);
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const request = await page.evaluate(() => window.requests[0]);
  assert.equal(request.prompt, '保留原有草稿\n请按标记调整\n图中标记 1：这一块需要改色');
  assert.deepEqual(request.images, [{ mime: 'image/png', data: saved.split(',')[1] }]);
});

test('历史图片移除背景和擦除后添加副本，关闭时可放弃编辑', async (t) => {
  const { page, editor, thumbnail, button, viewer, drag, pixel, data } = await openImage(t, 'dark');
  await editor.fill('保留原图');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await thumbnail.click();
  await button('移除背景').click();
  await button('应用移除').click();
  assert.equal((await pixel(5, 5))[3], 0);
  assert.deepEqual(await pixel(300, 180), [255, 255, 255, 255]);
  await button('擦除').click();
  await drag(0.45, 0.5, 0.55, 0.5);
  assert.equal((await pixel(300, 180))[3], 0);
  await button('关闭图片预览').click();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await button('添加到对话').click();
  await viewer.waitFor({ state: 'detached' });
  assert.equal(await thumbnail.locator('img').getAttribute('src'), data);
  const edited = page.getByRole('button', { name: '查看图片：sample-编辑.png' });
  const url = await edited.locator('img').getAttribute('src');
  assert.notEqual(url, data);
  await edited.click();
  await button('标注').click();
  await drag(0.3, 0.2, 0.7, 0.8);
  await button('关闭图片预览').click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await viewer.waitFor({ state: 'detached' });
  assert.equal(await edited.locator('img').getAttribute('src'), url);
});

test('缩放平移后画箭头和文字，取消未应用的尺寸，回车发送编辑结果', async (t) => {
  const { page, thumbnail, button, viewer, surface, drag, pixel, point, canvas } = await openImage(t);
  await thumbnail.click();
  await button('隐藏编辑工具').click();
  assert.equal(await button('标注').count(), 0);
  await button('显示编辑工具').click();
  await button('标注').click();
  await button('箭头').click();
  await button('绿色').click();
  await page.keyboard.press('+');
  for (let i = 0; i < 4; i++) await button('放大').click();
  const before = await surface.boundingBox();
  assert.ok(before.width > 1280);
  await page.keyboard.down('Alt');
  await drag(0.5, 0.5, 0.45, 0.45);
  await page.keyboard.up('Alt');
  assert.ok((await surface.boundingBox()).x < before.x - 50);
  await drag(0.4, 0.5, 0.65, 0.5);
  const [r, g, b] = await pixel(300, 180);
  assert.ok(g > r + 75 && g > b + 20 && r < 110);
  await button('适应窗口').click();
  await button('文字').click();
  const anchor = await point(0.3, 0.25);
  await page.mouse.click(anchor.x, anchor.y);
  await viewer.getByLabel('标注文字').fill('这里');
  await button('完成').click();
  const painted = await canvas.evaluate((el) =>
    Array.from(el.getContext('2d').getImageData(180, 77, 50, 26).data).some((v, i) => i % 4 === 1 && v === 151),
  );
  assert.ok(painted);
  await button('调整大小').click();
  await button('锁定比例').click();
  await viewer.getByLabel('高（像素）').fill('256');
  assert.equal(await viewer.getByLabel('宽（像素）').inputValue(), '600');
  assert.ok(await button('发送图片').isDisabled());
  assert.ok(await button('保存图片').isDisabled());
  await page.keyboard.press('Escape');
  assert.equal(await button('应用尺寸').count(), 0);
  assert.equal(await canvas.evaluate((el) => el.height), 360);
  const expected = await canvas.evaluate((el) => el.toDataURL().split(',')[1]);
  const input = viewer.getByLabel('图片说明');
  await input.fill('看一下箭头指的位置');
  await input.press('Enter');
  await viewer.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.requests.length === 1);
  const request = await page.evaluate(() => window.requests[0]);
  assert.equal(request.prompt, '看一下箭头指的位置');
  assert.equal(request.images[0].data, expected);
});

test('队列中的图片能单独编辑并保留当前草稿', async (t) => {
  const { page, editor, thumbnail, upload, file, button, viewer, drag, canvas } = await openImage(t);
  await editor.fill('等待');
  await editor.press('Enter');
  await page.waitForFunction(() => window.finishTurn);
  await upload.setInputFiles({ ...file, name: 'queue.png' });
  await page.getByRole('button', { name: '查看图片：queue.png' }).click();
  await viewer.getByLabel('图片说明').fill('排队内容');
  await button('加入发送队列').click();
  await editor.fill('另一条草稿');
  const queued = page.locator('[data-queued-message-id]');
  await queued.hover();
  await queued.getByRole('button', { name: '编辑消息' }).click();
  await queued.getByRole('button', { name: '查看图片：queue.png' }).click();
  await button('擦除').click();
  await drag(0.2, 0.2, 0.7, 0.8);
  const expected = await canvas.evaluate((el) => el.toDataURL().split(',')[1]);
  await viewer.getByLabel('图片说明').fill('已擦除');
  await button('更新附件').click();
  await queued.getByRole('button', { name: '查看图片：queue-编辑.png' }).waitFor();
  await queued.getByRole('button', { name: '保存' }).click();
  await page.evaluate(() => window.finishTurn());
  await page.waitForFunction(() => window.requests.length === 2);
  const request = await page.evaluate(() => window.requests[1]);
  assert.equal(request.prompt, '排队内容\n已擦除');
  assert.equal(request.images[0].data, expected);
  assert.equal(await editor.innerText(), '另一条草稿');
  assert.equal(await thumbnail.count(), 1);
});

test('在模型回复里编辑本地图片，手动选择背景、编辑评论和取消操作', async (t) => {
  const { page, editor, button, viewer, pixel, point } = await openImage(t);
  await page.evaluate(() => (window.imageReply = '![示意图](/alpha/diagram.png)'));
  await editor.fill('生成图片');
  await editor.press('Enter');
  await page.getByRole('button', { name: '查看图片：示意图' }).click();
  await viewer.getByLabel('图片文件操作').waitFor();
  await button('移除背景').click();
  await button('应用移除').waitFor();
  const center = await point(0.5, 0.5);
  await page.mouse.click(center.x, center.y);
  await viewer.getByText('已选取区域').waitFor();
  await button('应用移除').click();
  assert.equal((await pixel(300, 180))[3], 0);
  assert.equal((await pixel(5, 5))[3], 255);
  await button('添加评论').click();
  await page.mouse.click(center.x, center.y);
  await viewer.getByLabel('评论内容').fill('旧评论');
  await button('完成').click();
  await viewer.getByText('旧评论').click();
  await viewer.getByLabel('评论内容').fill('新评论');
  await button('完成').click();
  await viewer.getByText('新评论').click();
  await button('删除评论').click();
  assert.equal(await viewer.getByText('新评论').count(), 0);
  await button('撤销').click();
  await button('添加到对话').click();
  await viewer.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement.hasAttribute('data-native-chat-prompt-editor'));
  assert.equal(await editor.innerText(), '图中标记 1：新评论');
});

test('网络图片遵守跨域读取限制，保留只读预览与关闭操作', async (t) => {
  const { page, editor, file, viewer, button, canvas } = await openImage(t);
  await page.route('https://images.example.test/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: file.buffer,
      headers: {
        'access-control-allow-origin': route.request().url().endsWith('allowed.png') ? '*' : 'https://other.example.test',
      },
    }),
  );
  await page.evaluate(
    () =>
      (window.imageReply =
        '![跨域预览](https://images.example.test/plain.png)\n\n![可编辑](https://images.example.test/allowed.png)'),
  );
  await editor.fill('查看远程图');
  await editor.press('Enter');
  await page.getByRole('button', { name: '查看图片：跨域预览' }).click();
  await viewer.getByText('此网站仅允许预览图片').waitFor();
  assert.ok(await button('复制图片').isDisabled());
  assert.equal(await button('擦除').count(), 0);
  await button('放大').click();
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看图片：可编辑' }).click();
  await button('标注').click();
  await canvas.waitFor();
  assert.equal(await canvas.evaluate((el) => el.width), 600);
});

test('大图只降低预览分辨率，按目标尺寸导出标注和透明背景', async (t) => {
  const { page, thumbnail, button, viewer, canvas, drag } = await openImage(t);
  await thumbnail.click();
  await button('移除背景').click();
  await button('应用移除').click();
  await button('调整大小').click();
  await viewer.getByLabel('宽（像素）').fill('10000');
  assert.ok(await button('应用尺寸').isDisabled());
  await viewer.getByLabel('宽（像素）').fill('3000');
  await button('应用尺寸').click();
  await button('标注').click();
  await drag(0.35, 0.5, 0.65, 0.5);
  const size = await canvas.evaluate((el) => [el.width, el.height]);
  assert.ok(size[0] < 3000 && size[0] * size[1] <= 4194304);
  await button('保存图片').click();
  await page.waitForFunction(() => window.saved);
  const result = await page.evaluate(async () => {
    const img = new Image();
    img.src = window.saved[0];
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const sample = (x, y) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(img, x, y, 1, 1, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    return { size: [img.naturalWidth, img.naturalHeight], corner: sample(5, 5), line: sample(1500, 900), blue: sample(750, 900) };
  });
  assert.deepEqual(result.size, [3000, 1800]);
  assert.equal(result.corner[3], 0);
  assert.deepEqual(result.line, [230, 45, 57, 255]);
  assert.deepEqual(result.blue, [21, 121, 180, 255]);
  await button('撤销').click();
  await button('撤销').click();
  assert.deepEqual(await canvas.evaluate((el) => [el.width, el.height]), [600, 360]);
  await button('重做').click();
  await button('重做').click();
  await button('更新附件').click();
  await viewer.waitFor({ state: 'detached' });
  const updated = page.getByRole('button', { name: '查看图片：sample-编辑.png' }).locator('img');
  assert.ok(await updated.evaluate((img) => img.src === window.saved[0]));
});

test('拖动移除背景的容差时，状态文字变化不移动滑块和操作按钮', async (t) => {
  const { page, thumbnail, button, viewer, point } = await openImage(t);
  await thumbnail.click();
  await button('移除背景').click();
  const slider = viewer.getByRole('slider', { name: '容差' });
  const controls = slider.or(button('取消')).or(button('应用移除'));
  const automatic = viewer.getByText('自动识别边缘，可点图取色');
  const sampled = viewer.getByText('已选取区域');
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await automatic.waitFor();
    // Capture even brief processing states without racing the background worker.
    await controls.evaluateAll((elements) => {
      const status = document.querySelector('[data-native-chat-media-viewer] [role="status"]');
      const layouts = [];
      const record = () => {
        const boxes = elements.map((el) => el.getBoundingClientRect().toJSON());
        layouts.push({ text: status.textContent, boxes });
      };
      record();
      const observer = new MutationObserver(record);
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      window.readToleranceLayouts = () => {
        observer.disconnect();
        return layouts;
      };
    });

    const { x, y, width: track, height } = await slider.boundingBox();
    await page.mouse.move(x + 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + track - 2, y + height / 2, { steps: 5 });
    await page.mouse.up();
    await automatic.waitFor();
    assert.equal(await slider.inputValue(), '120');
    const center = await point(0.5, 0.5);
    await page.mouse.click(center.x, center.y);
    await sampled.waitFor();
    await slider.press('Home');
    await sampled.waitFor();
    assert.equal(await slider.inputValue(), '0');
    await button('自动').click();
    await automatic.waitFor();

    const layouts = await page.evaluate(() => window.readToleranceLayouts());
    assert.equal(layouts[0].boxes.length, 3);
    assert.equal(layouts[1].text, '正在处理…');
    for (const { text, boxes } of layouts) assert.deepEqual(boxes, layouts[0].boxes, width + 'px ' + text);
  }
});

test('后台线程不可用时仍能取消、重试并应用移除背景', async (t) => {
  const { page, thumbnail, button, viewer, pixel, canvas } = await openImage(t);
  await thumbnail.click();
  await page.evaluate(() => {
    window.Worker = class {
      constructor() {
        throw Error('unavailable');
      }
    };
  });
  await button('移除背景').click();
  await viewer.getByText('自动识别边缘，可点图取色').waitFor();
  assert.equal((await pixel(5, 5))[3], 0);
  await button('取消').click();
  assert.equal(await canvas.count(), 0);
  assert.ok(await button('撤销').isDisabled());
  await button('移除背景').click();
  await button('应用移除').click();
  assert.equal((await pixel(5, 5))[3], 0);
  assert.deepEqual(await pixel(300, 180), [255, 255, 255, 255]);
  await button('撤销').click();
  await button('关闭图片预览').click();
  await viewer.waitFor({ state: 'detached' });
});

test('图片编码失败时保留编辑，禁止发送未编辑原图，重试后可更新附件', async (t) => {
  const { page, thumbnail, button, viewer, canvas, drag } = await openImage(t);
  await thumbnail.click();
  await button('擦除').click();
  await drag(0.2, 0.5, 0.8, 0.5);
  await canvas.evaluate((el) => {
    el.toDataURL = () => 'data:,';
  });
  await button('发送图片').click();
  await viewer.getByText('图片尺寸超过当前设备限制，请缩小后重试').waitFor();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  await canvas.evaluate((el) => {
    delete el.toDataURL;
  });
  await button('更新附件').click();
  await viewer.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看图片：sample-编辑.png' }).waitFor();
});

test('解锁比例改宽后，旧标记跟随图片，新橡皮保持圆形，取色仍按原图定位', async (t) => {
  const { page, thumbnail, viewer, button, point, pixel } = await openImage(t);
  const clickAt = async (x, y) => {
    const p = await point(x, y);
    await page.mouse.click(p.x, p.y);
  };
  await thumbnail.click();
  await button('添加评论').click();
  await clickAt(0.25, 0.25);
  await viewer.getByLabel('评论内容').fill('原图标记');
  await button('完成').click();
  await button('调整大小').click();
  await button('锁定比例').click();
  await viewer.getByLabel('宽（像素）').fill('300');
  await button('应用尺寸').click();
  await button('添加评论').click();
  await clickAt(0.25, 0.25);
  assert.equal(await viewer.getByLabel('评论内容').inputValue(), '原图标记');
  await button('取消').click();
  await button('擦除').click();
  await clickAt(0.5, 0.5);
  for (const [x, y] of [
    [160, 180],
    [150, 190],
  ])
    assert.equal((await pixel(x, y))[3], 0);
  for (const [x, y] of [
    [170, 180],
    [150, 200],
  ])
    assert.equal((await pixel(x, y))[3], 255);
  await button('移除背景').click();
  await clickAt(0.5, 0.5);
  await viewer.getByText('已选取区域').waitFor();
  await button('应用移除').click();
  assert.equal((await pixel(150, 200))[3], 0);
  assert.equal((await pixel(5, 5))[3], 255);
});

test('自动移除背景不会把整张纯色图清空', async (t) => {
  const { page, upload, viewer, button } = await openImage(t);
  const solid = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#137abe';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(',')[1];
  });
  await upload.setInputFiles({ name: 'solid.png', mimeType: 'image/png', buffer: Buffer.from(solid, 'base64') });
  await page.getByRole('button', { name: '查看图片：solid.png' }).click();
  await button('移除背景').click();
  await viewer.getByText('自动移除会清空整张图片，请降低容差或点图取色').waitFor();
  assert.ok(await button('应用移除').isDisabled());
  await button('取消').click();
  assert.ok(await button('撤销').isDisabled());
  assert.equal(await button('发送图片').count(), 0);
});

test('纯文字模型保留编辑和说明到草稿，不会从图片窗口误发', async (t) => {
  const { page, thumbnail, viewer, button, editor, drag } = await openImage(t, 'light', true);
  await thumbnail.click();
  await viewer.getByText(/当前模型仅支持文字/).waitFor();
  assert.equal(await button('发送图片').count(), 0);
  await button('标注').click();
  await button('椭圆').click();
  await drag(0.3, 0.25, 0.7, 0.75);
  const input = viewer.getByLabel('图片说明');
  await input.fill('查看圆圈');
  await input.press('Enter');
  await viewer.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看图片：sample-编辑.png' }).waitFor();
  assert.equal(await editor.innerText(), '查看圆圈');
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});
