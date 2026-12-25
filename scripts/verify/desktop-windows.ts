import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Page } from 'playwright';
import type { DesktopBridge } from '../../src/shared/desktop.js';
import { DesktopRuntime } from './desktop-runtime.js';
import { HttpClient, root, until } from './harness.js';

if (process.platform !== 'win32') throw new Error('此验收仅用于 Windows 桌面端');
const directory = path.join(root, 'artifacts/desktop', 'windows-' + Date.now());
const packaged = process.env.DESKTOP_EXECUTABLE;
const scale = process.env.DESKTOP_CHROME_SCALE;
if (scale && !['1', '1.25', '1.5', '2'].includes(scale)) throw new Error('Unsupported acceptance scale');
const runtime = new DesktopRuntime(path.join(directory, 'profile'), packaged ?? createRequire(import.meta.url)('electron'),
  [...(packaged ? [] : [root]), ...(scale ? ['--force-device-scale-factor=' + scale] : [])]);
const errors: string[] = [];
const close = () => runtime.application!.evaluate(({ BrowserWindow }) => {
  BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http:'))!.close();
});
const inspect = () => runtime.application!.evaluate(({ BrowserWindow, screen }) => {
  const parent = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http:'))!;
  const children = parent.getChildWindows();
  const child = children[0];
  return {
    enabled: parent.isEnabled(), visible: parent.isVisible(), parent: parent.getBounds(), count: children.length,
    modal: child?.isModal(), shown: child?.isVisible(), id: child?.id, bounds: child?.getBounds(),
    displays: screen.getAllDisplays().map(({ workArea, scaleFactor }) => ({ workArea, scaleFactor })),
    native: (globalThis as any).nativeCalls as string[],
  };
});
// The document can be ready before Windows has actually shown the modal.
const shownModal = () => until(async () => {
  const state = await inspect();
  return state.shown && !state.enabled ? state : false;
}, 5000);
async function dismiss(page: Page, button: string) {
  await runtime.dismissPrompt(page, button);
  await until(async () => (await inspect()).enabled);
}
async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(directory, name + '.png') });
}

async function verifyLongRisk(page: Page) {
  const original = await page.evaluate(() => {
    const data = document.documentElement.dataset;
    const previous = data.workspaceDrafts!;
    const [draft] = JSON.parse(previous);
    data.workspaceDrafts = JSON.stringify(Array.from({ length: 45 }, (_, index) => ({ ...draft, id: 'test-' + index })));
    return previous;
  });
  try {
    await close();
    const first = await runtime.promptPage('关闭 DBForester');
    await first.getByRole('button', { name: '退出应用' }).click();
    const risk = await runtime.promptPage('退出 DBForester？');
    await risk.locator('.pending-edits-list > li').last().waitFor({ state: 'attached' });
    await risk.waitForFunction(() => {
      const main = document.querySelector('main')!;
      const footer = document.querySelector('footer')!.getBoundingClientRect();
      return main.clientHeight > 100 && main.scrollHeight > main.clientHeight && footer.bottom <= innerHeight + 1;
    });
    const visible = await risk.evaluate(() => {
      const main = document.querySelector('main')!;
      main.scrollTop = main.scrollHeight;
      const title = document.querySelector('header')!.getBoundingClientRect();
      const buttons = [...document.querySelectorAll('footer button')].map(button => button.getBoundingClientRect());
      return main.scrollTop > 0 && title.top === 0 && buttons.length === 2 && buttons.every(rect =>
        Math.abs(rect.height - 32) < 1 && rect.top > title.bottom && rect.bottom <= innerHeight && rect.right <= innerWidth);
    });
    assert(visible);
    await shot(risk, 'scroll-end');
    await dismiss(risk, '继续使用');
    console.log('PASS 长列表仅正文滚动，标题和底部操作始终可见');
  } finally {
    await page.evaluate(original => { document.documentElement.dataset.workspaceDrafts = original; }, original);
  }
}

async function verifyTray() {
  const app = runtime.application!;
  const trigger = async () => {
    await app.evaluate(({ app }) => {
      const { tray } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      tray.emit('right-click', {}, tray.getBounds());
    });
    const menu = await until(async () => app.windows().find(w => w.url().endsWith('/windows/tray.html') && !w.isClosed()) || false, 6000);
    await menu.getByRole('menu').waitFor();
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w =>
      w.webContents.getURL().endsWith('/windows/tray.html') && w.isVisible())));
    return menu;
  };
  const key = async (menu: Page, key: string) => {
    await menu.keyboard.press(key).catch(error => { if (!menu.isClosed()) throw error; });
    await until(async () => menu.isClosed(), 5000);
  };
  await close();
  const choice = await runtime.promptPage('关闭 DBForester');
  await choice.getByRole('checkbox').check();
  await runtime.dismissPrompt(choice, '收起到托盘');
  await until(async () => !(await inspect()).visible);
  await until(async () => JSON.parse(await fs.readFile(path.join(runtime.home, 'window-close.json'), 'utf8')) === 'tray');
  const first = await trigger();
  assert.deepEqual(await first.getByRole('menuitem').allTextContents(), ['显示窗口', '退出']);
  assert.equal(await first.evaluate(() => 'dbForesterDesktop' in window || 'dbForesterPrompt' in window || 'require' in window), false);
  assert.equal((await inspect()).visible, false);
  const geometry = await app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/windows/tray.html'))!;
    return { bounds: window.getBounds(), area: screen.getDisplayMatching(window.getBounds()).workArea, parent: !!window.getParentWindow() };
  });
  const { bounds, area } = geometry;
  assert(!geometry.parent && bounds.x >= area.x - 1 && bounds.y >= area.y - 1);
  assert(bounds.x + bounds.width <= area.x + area.width + 1 && bounds.y + bounds.height <= area.y + area.height + 1);
  await shot(first, 'tray-menu');
  await key(first, 'Escape');
  assert.equal((await inspect()).visible, false);

  const second = await trigger();
  await second.keyboard.press('ArrowDown');
  assert.equal(await second.evaluate(() => document.activeElement?.textContent), '显示窗口');
  await second.keyboard.press('ArrowUp');
  assert.equal(await second.evaluate(() => document.activeElement?.textContent), '退出');
  await second.keyboard.press('ArrowDown');
  await key(second, 'Enter');
  await until(async () => (await inspect()).visible);

  const blur = await trigger();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http:'))!.focus());
  await until(async () => blur.isClosed(), 5000);
  await close();
  await until(async () => !(await inspect()).visible);
  const quit = await trigger();
  await quit.keyboard.press('End');
  await key(quit, 'Enter');
  await runtime.dismissPrompt(await runtime.promptPage('退出 DBForester？'), '继续使用');
  assert((await inspect()).visible);
  console.log('PASS 托盘隐藏、位置、菜单失焦、Esc、方向键、Enter、退出取消与偏好保存');

  // Observe native fallback without opening a real, blocking OS menu in CI.
  await app.evaluate(({ app }) => {
    const { tray } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
    (globalThis as any).nativeMenus = [];
    tray.popUpContextMenu = (menu: Electron.Menu) => (globalThis as any).nativeMenus.push(menu.items.map(item => item.label));
  });
  await trigger();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/windows/tray.html'))!.emit('unresponsive'));
  await until(() => app.evaluate(() => (globalThis as any).nativeMenus.length === 1));
  assert.deepEqual(await app.evaluate(() => (globalThis as any).nativeMenus), [['显示窗口', '', '退出']]);
  await close();
  await until(async () => !(await inspect()).visible);
  await app.evaluate(({ app }) => {
    const { tray } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
    tray.emit('double-click');
  });
  assert((await inspect()).visible);
  console.log('PASS 菜单无响应时回到原有托盘菜单，双击仍可恢复');

  await app.evaluate(({ app }) => {
    const { tray } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
    tray.destroy();
  });
  await close();
  const unavailable = await runtime.promptPage('关闭 DBForester');
  await unavailable.getByText(/系统托盘不可用/).waitFor();
  assert.equal(await unavailable.getByRole('button', { name: '收起到托盘' }).count(), 0);
  await dismiss(unavailable, '取消');
  assert((await inspect()).visible);
  assert.equal(JSON.parse(await fs.readFile(path.join(runtime.home, 'window-close.json'), 'utf8')), 'tray');
  console.log('PASS 托盘不可用时没有收起选项，取消不隐藏窗口也不覆盖偏好');
}

try {
  const page = await runtime.start();
  const app = runtime.application!;
  page.setDefaultTimeout(10000);
  app.on('window', child => child.on('pageerror', error => errors.push(error.message)));
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ dialog, BrowserWindow }) => {
    const native: string[] = (globalThis as any).nativeCalls = [];
    dialog.showMessageBoxSync = () => { native.push('sync'); return 0; };
    dialog.showMessageBox = async () => { native.push('async'); return { response: 0, checkboxChecked: false }; };
    const owner = BrowserWindow.getAllWindows()[0];
    owner.setSize(1000, 700);
    owner.center();
  });
  const http = new HttpClient(runtime.url);
  const instance = JSON.parse(await fs.readFile(path.join(runtime.home, 'data/instance.json'), 'utf8'));
  const password = randomBytes(18).toString('hex');
  await http.call('POST', '/api/auth/setup', { username: 'preview', password, setup_token: instance.bootstrapToken });
  await page.goto(runtime.url);
  await page.getByLabel('用户名', { exact: true }).fill('preview');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await page.getByRole('menuitem', { name: '连接管理' }).click();
  await page.getByRole('button', { name: '新建连接' }).click();
  const draft = page.getByLabel('连接名称', { exact: true });
  await draft.fill('验收中未保存的连接');
  await page.waitForFunction(() => document.documentElement.dataset.workspaceDirty === 'true');
  const settings = () => page.evaluate(() => (window as unknown as { dbForesterDesktop: DesktopBridge }).dbForesterDesktop.getState());
  await close();
  const first = await runtime.promptPage('关闭 DBForester');
  const data = await shownModal();
  console.log(JSON.stringify(data));
  assert(data.modal && data.visible && !data.enabled && data.count === 1 && data.bounds);
  assert.equal(await page.locator('.desktop-prompt,.desktop-exit').count(), 0);
  assert(Math.abs(data.bounds.x + data.bounds.width / 2 - (data.parent.x + data.parent.width / 2)) <= 2);
  assert(Math.abs(data.bounds.y + data.bounds.height / 2 - (data.parent.y + data.parent.height / 2)) <= 2);
  assert.deepEqual(await first.evaluate(() => [
    getComputedStyle(document.querySelector('header')!).getPropertyValue('app-region'),
    getComputedStyle(document.querySelector('.prompt-close')!).getPropertyValue('app-region'),
    document.activeElement?.getAttribute('aria-label'),
    'dbForesterDesktop' in window || 'require' in window || 'ipcRenderer' in window,
  ]), ['drag', 'no-drag', '取消', false]);
  await shot(first, 'close');
  const moved = await app.evaluate(({ BrowserWindow, screen }, id) => {
    const modal = BrowserWindow.fromId(id!)!;
    const owner = modal.getParentWindow()!;
    const other = screen.getAllDisplays().find(display => display.id !== screen.getDisplayMatching(owner.getBounds()).id);
    const area = (other ?? screen.getDisplayMatching(owner.getBounds())).workArea;
    modal.setPosition(area.x + 32, area.y + 42);
    return modal.getBounds();
  }, data.id);
  await first.getByRole('checkbox').check();
  await close();
  assert.equal((await inspect()).id, data.id);
  await first.getByRole('button', { name: '退出应用' }).click();
  const second = await runtime.promptPage('退出 DBForester？');
  await until(() => second.getByRole('button', { name: '继续使用' }).evaluate(button => button === document.activeElement));
  const next = await inspect();
  assert.equal(first, second);
  assert.equal(next.id, data.id);
  assert.equal(next.count, 1);
  assert(next.bounds && Math.abs(next.bounds.x - moved.x) <= 1 && Math.abs(next.bounds.y - moved.y) <= 1);
  assert(await second.getByText('1 项待处理编辑将在退出后清空').isVisible());
  await shot(second, 'risk');
  // Target the disabled owner directly to exercise stray input, including a
  // key already headed for the workspace when the modal takes focus.
  await page.keyboard.press('x');
  await page.keyboard.press('Escape');
  assert(await draft.isVisible(), 'A key reached the workspace beneath the modal');
  assert.equal(await draft.inputValue(), '验收中未保存的连接');
  const button = await page.locator('.ant-modal-close:visible').last().boundingBox();
  assert(button);
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  assert.equal((await inspect()).id, data.id);
  assert(await draft.isVisible(), 'A click reached the workspace beneath the modal');
  const back = await app.evaluate(({ BrowserWindow }, id) => {
    const modal = BrowserWindow.fromId(id!)!;
    const owner = modal.getParentWindow()!.getBounds();
    modal.setPosition(owner.x + 44, owner.y + 52);
    return modal.getBounds();
  }, data.id);
  const returned = await inspect();
  assert.equal(returned.id, data.id);
  assert(!returned.enabled && returned.modal);
  assert.equal(returned.bounds?.x, back.x);
  assert.notEqual(returned.bounds?.x, data.bounds.x);
  if (data.displays.length > 1) {
    assert(moved.x < data.parent.x || moved.x >= data.parent.x + data.parent.width
      || moved.y < data.parent.y || moved.y >= data.parent.y + data.parent.height);
  }
  console.log('窗口位置', JSON.stringify({ moved, second: next.bounds, back }));
  await dismiss(second, '继续使用');
  assert.equal((await settings()).closeBehavior, 'ask');
  assert.equal(await draft.inputValue(), '验收中未保存的连接');
  await assert.rejects(fs.access(path.join(runtime.home, 'window-close.json')), { code: 'ENOENT' });
  await draft.press('End');
  await page.keyboard.press('x');
  assert.equal(await draft.inputValue(), '验收中未保存的连接x');
  await page.keyboard.press('Backspace');
  assert.equal(await draft.inputValue(), '验收中未保存的连接');
  console.log('PASS 确认期间阻止主窗口接收按键和点击，取消后恢复编辑');
  console.log('PASS 两步复用模态窗口、重复关闭、取消后草稿与偏好不变');

  await close();
  const again = await runtime.promptPage('关闭 DBForester');
  const reopened = await shownModal();
  assert.notEqual(reopened.id, data.id);
  assert.deepEqual(reopened.bounds, data.bounds);
  await dismiss(again, '关闭');
  assert.deepEqual((await inspect()).native, []);
  console.log('PASS 独立重开恢复位置与标题关闭');

  // Where two work areas share an edge, a prompt can be fully visible on both.
  const areas = data.displays.map(display => display.workArea);
  const right = areas.find(area => areas.some(left => left.x + left.width === area.x
    && left.y === area.y && Math.min(left.height, area.height) >= 400));
  if (right) {
    await close();
    const choice = await runtime.promptPage('关闭 DBForester');
    const atEdge = await app.evaluate(({ BrowserWindow }, edge) => {
      const dialog = BrowserWindow.getAllWindows().find(window => window.isModal())!;
      dialog.setPosition(edge.x - 140, edge.y + 50);
      return dialog.id;
    }, right);
    await choice.getByRole('button', { name: '退出应用' }).click();
    const risk = await runtime.promptPage('退出 DBForester？');
    await until(async () => ((await inspect()).bounds?.height ?? 0) > data.bounds!.height);
    const surface = await inspect();
    assert.equal(surface.id, atEdge);
    assert(surface.bounds && Math.abs(surface.bounds.x - (right.x - 140)) <= 1);
    await dismiss(risk, '继续使用');
    console.log('PASS 两步确认保留双屏交界处的窗口位置');
  }

  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.evaluate(() => { location.reload(); location.reload(); });
  const reload = await runtime.promptPage('离开当前工作区？');
  assert.equal((await inspect()).count, 1);
  await shot(reload, 'reload');
  await dismiss(reload, '继续编辑');
  assert.equal(navigations, 0);
  assert.equal(await draft.inputValue(), '验收中未保存的连接');
  await page.evaluate(() => { location.reload(); });
  const approved = await runtime.promptPage('离开当前工作区？');
  await dismiss(approved, '确认离开');
  await until(async () => navigations > 0);
  await page.getByRole('menuitem', { name: '连接管理' }).waitFor();
  assert.equal(navigations, 1);
  assert.deepEqual((await inspect()).native, []);
  console.log('PASS 取消刷新保留当前内容，确认仅重放一次刷新');

  await page.getByRole('menuitem', { name: '连接管理' }).click();
  await page.getByRole('button', { name: '新建连接' }).click();
  await draft.fill('需要保护的第二份草稿');
  await page.waitForFunction(() => document.documentElement.dataset.workspaceDirty === 'true');
  const originalInput = await draft.elementHandle();
  await page.evaluate(() => { location.href = location.pathname + '?test=other'; });
  await until(async () => (await inspect()).native.length > 0);
  assert.deepEqual((await inspect()).native, ['sync']);
  assert.equal(navigations, 1);
  assert.equal(await draft.inputValue(), '需要保护的第二份草稿');
  console.log('PASS 不重放其他导航，原生同步确认取消后保留草稿');

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('unresponsive'));
  await close();
  await until(async () => (await inspect()).native.length === 2);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('responsive'));
  await close();
  await runtime.promptPage('关闭 DBForester');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.isModal())!.webContents.forcefullyCrashRenderer());
  await until(async () => (await inspect()).native.length === 3);
  assert.deepEqual((await inspect()).native, ['sync', 'async', 'async']);
  assert.equal((await inspect()).count, 0);
  assert.equal((await settings()).closeBehavior, 'ask');
  assert.deepEqual(errors, []);
  console.log('PASS 主窗口无响应、确认渲染进程终止后仅打开一次原生备用确认');
  await app.evaluate(({ BrowserWindow }) => {
    const load = BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile = function (file, options) {
      BrowserWindow.prototype.loadFile = load;
      if (this.isModal()) return Promise.reject(new Error('Simulated prompt resource failure'));
      return load.call(this, file, options);
    };
  });
  await close();
  await until(async () => (await inspect()).native.length === 4);
  assert.deepEqual((await inspect()).native, ['sync', 'async', 'async', 'async']);
  assert.equal((await inspect()).count, 0);
  // The vetoed navigation leaves the original input mounted. Measure it
  // after the opening animation has finished.
  const field = await originalInput.boundingBox();
  assert(field);
  await page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
  assert(await originalInput.evaluate(input => input === document.activeElement));
  await originalInput.dispose();
  await page.keyboard.press('End');
  await page.keyboard.press('x');
  assert.equal(await draft.inputValue(), '需要保护的第二份草稿x');
  await page.keyboard.press('Backspace');
  console.log('PASS 自绘确认页加载失败仅调用一次原生备用确认，取消后恢复编辑');

  await verifyLongRisk(page);
  await verifyTray();
  assert.equal(await draft.inputValue(), '需要保护的第二份草稿');
  assert.deepEqual(errors, []);
} catch (error) {
  console.error('Windows 确认窗口验收失败', await inspect().catch(() => null), errors);
  // Release an unfinished close choice so normal teardown can quit the fixture.
  await runtime.application?.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(window => window.isModal())?.close();
  }).catch(() => {});
  throw error;
} finally {
  await runtime.close();
  console.log(directory);
}
