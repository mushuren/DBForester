import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DesktopRuntime } from './desktop-runtime.js';
import { directories, Fixtures, HttpClient, createConnection, root, until } from './harness.js';
import type { DesktopBridge, DesktopCommand } from '../../src/shared/desktop.js';

type DesktopWindow = Window & { dbForesterDesktop: DesktopBridge };
const scale = process.env.DESKTOP_CHROME_SCALE;
if (scale && !['1', '1.25', '1.5', '2'].includes(scale)) throw new Error('Unsupported acceptance scale');
const directory = path.join(root, 'artifacts/desktop', `chrome-${Date.now()}-${scale ?? 'system'}`);
await fs.mkdir(directory, { recursive: true });
const executable = path.resolve(process.env.DESKTOP_EXECUTABLE ?? 'out/desktop/win32-x64/win-unpacked/DBForester.exe');
const expectedVersion: string = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const runtime = new DesktopRuntime(path.join(directory, '用户 数据'), executable, scale ? [`--force-device-scale-factor=${scale}`] : []);
const records: { name: string; status: string; error?: string }[] = [];
const errors: string[] = [];
const layouts: unknown[] = [];
let displays: { size: { width: number; height: number }; scaleFactor: number }[] = [];
let fixtures: Fixtures | undefined;
let clipboardSaved = false;
async function check(name: string, run: () => Promise<void>) {
  try { await run(); records.push({ name, status: 'passed' }); console.log('PASS ' + name); }
  catch (error) { records.push({ name, status: 'failed', error: String(error) }); throw error; }
}
try {
  const page = await runtime.start();
  displays = await runtime.application!.evaluate(({ screen }) => screen.getAllDisplays().map(({ size, scaleFactor }) => ({ size, scaleFactor })));
  page.on('pageerror', error => errors.push(error.message));
  const bar = page.getByRole('menubar', { name: '桌面菜单' });
  const popup = () => page.locator('.desktop-menu-popup:not(.ant-dropdown-hidden)');
  const closedMenus = () => page.waitForFunction(() => document.querySelectorAll('.desktop-menu-popup:not(.ant-dropdown-hidden)').length === 0);
  const menu = async (group: string, command: string) => {
    await bar.getByRole('menuitem', { name: group, exact: true }).click();
    await popup().getByRole('menuitem', { name: new RegExp('^' + command) }).click();
  };
  await check('首次设置页顶部栏、受限桥与运行版本', async () => {
    await page.getByRole('heading', { name: '创建管理员', exact: true }).waitFor();
    await bar.waitFor();
    const info = await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getInfo());
    assert.equal(info.version, expectedVersion);
    assert.equal(info.platform, process.platform);
    assert.equal(info.arch, process.arch);
    assert(!('electron' in info) && !('dirty' in info.build));
    assert(info.build.builtAt && Number.isFinite(Date.parse(info.build.builtAt)));
    assert.equal(await page.evaluate(() => 'require' in window), false);
    assert.equal(await page.evaluate(() => 'process' in window || 'ipcRenderer' in window), false);
    assert(await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('openExternal' as DesktopCommand).then(() => false, () => true)));
    assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarVisible()), false);
    const rejectedCaller = await runtime.application!.evaluate(async ({ app, BrowserWindow }, origin) => {
      const other = new BrowserWindow({ show: false, webPreferences: { preload: app.getAppPath() + '/dist/desktop/desktop/preload.cjs', sandbox: true, contextIsolation: true, nodeIntegration: false } });
      try {
        await other.loadURL(origin);
        return await other.webContents.executeJavaScript('window.dbForesterDesktop ? Promise.all([window.dbForesterDesktop.getInfo(), window.dbForesterDesktop.getUpdateState(), window.dbForesterDesktop.runUpdateCommand("check")].map(value => value.then(() => "unexpected success", error => error.message))) : ["bridge missing"]');
      } finally { other.destroy(); }
    }, runtime.url);
    assert.equal(rejectedCaller.length, 3);
    for (const error of rejectedCaller) assert.match(error, /不允许的桌面调用来源/);
  });
  await check('窗口尺寸、页面缩放与原生控件安全区域', async () => {
    for (const [width, height] of [[1440, 1000], [1000, 700]]) {
      await runtime.application!.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]), [width, height]);
      for (const zoom of [1, 1.25, 1.5, 1.2 ** 5]) {
        await runtime.application!.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom);
        await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getState());
        await page.waitForFunction(() => Math.abs((document.querySelector('.desktop-titlebar')?.getBoundingClientRect().height ?? 0) - 40) < 1);
        const geometry = await page.evaluate(() => {
          const bounds = document.querySelector('.desktop-titlebar')!.getBoundingClientRect();
          const about = document.querySelector('.desktop-menubar>button:last-child')!.getBoundingClientRect();
          const safe = (navigator as Navigator & { windowControlsOverlay?: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay?.getTitlebarAreaRect();
          return { top: bounds.top, height: bounds.height, right: about.right, safeRight: safe ? safe.x + safe.width : innerWidth - 100,
            width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, dpr: devicePixelRatio };
        });
        layouts.push({ width, height, zoom, geometry });
        assert(Math.abs(geometry.top) < 1 && Math.abs(geometry.height - 40) < 1, JSON.stringify(geometry));
        assert(geometry.right <= geometry.safeRight + 1, JSON.stringify(geometry));
        assert(geometry.scrollWidth <= geometry.width + 1, JSON.stringify(geometry));
        await page.screenshot({ path: path.join(directory, `layout-${width}-${zoom}.png`), animations: 'disabled' });
      }
    }
    await runtime.application!.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]; win.webContents.setZoomFactor(1); win.setSize(1440, 1000);
    });
    await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getState());
  });
  await check('最大化、还原和贴边窗口保留原生标题栏安全区域', async () => {
    const app = runtime.application!;
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()));
    await bar.waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
    await until(async () => !await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()));
    for (const right of [false, true]) {
      const bounds = await app.evaluate(({ BrowserWindow, screen }, right) => {
        const window = BrowserWindow.getAllWindows()[0];
        const area = screen.getDisplayMatching(window.getBounds()).workArea;
        const width = Math.max(1000, Math.floor(area.width / 2));
        window.setBounds({ x: area.x + (right ? area.width - width : 0), y: area.y, width, height: Math.max(700, area.height) });
        return window.getBounds();
      }, right);
      await page.waitForFunction(() => {
        const about = document.querySelector('.desktop-menubar>button:last-child')?.getBoundingClientRect();
        const safe = (navigator as Navigator & { windowControlsOverlay?: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay?.getTitlebarAreaRect();
        return about && safe && about.right <= safe.right + 1;
      });
      layouts.push({ mode: right ? 'right-edge' : 'left-edge', bounds });
    }
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]; window.setSize(1440, 1000); window.center();
    });
  });
  if (process.env.DESKTOP_CHROME_LAYOUT_ONLY !== '1') {
    await runtime.application!.evaluate(async ({ clipboard, ClipboardItem }) => {
      const saved = [];
      for (const item of await clipboard.read()) {
        const contents: Record<string, Blob | Electron.ClipboardBookmark> = {};
        for (const type of item.types) contents[type] = await item.getType(type);
        saved.push(new ClipboardItem(contents));
      }
      (globalThis as any).__chromeClipboard = saved;
    });
    clipboardSaved = true;
    await check('关于版本、构建详情与复制信息', async () => {
      await bar.getByRole('menuitem', { name: '关于', exact: true }).click();
      const about = page.getByRole('dialog', { name: '关于 DBForester' });
      await about.getByText('版本 ' + expectedVersion, { exact: true }).waitFor();
      if (expectedVersion === '0.0.0') await about.getByText('尚未正式发布', { exact: true }).waitFor();
      else if (expectedVersion.includes('-')) await about.getByText('预发布版本', { exact: true }).waitFor();
      assert.equal(await about.getByRole('heading', { name: '技术详情', exact: true }).count(), 0);
      assert.equal(await about.locator('dt').allTextContents().then(labels => labels.join(',')), '系统,构建时间,提交标识');
      await about.getByText('构建时间', { exact: true }).waitFor();
      const updateState = await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState());
      if (updateState.status === 'unconfigured') {
        await about.getByText('更新服务尚未配置', { exact: true }).waitFor();
        assert(await about.getByRole('button', { name: '检查更新' }).isDisabled());
      }
      await about.getByRole('button', { name: '复制信息', exact: false }).click();
      await about.getByRole('button', { name: '已复制', exact: false }).waitFor();
      const copied = await runtime.application!.evaluate(({ clipboard }) => clipboard.readText());
      assert(copied.includes('版本：' + expectedVersion) && copied.includes('构建时间：') && !copied.includes('发布时间'));
      assert(!copied.includes('工作区') && !copied.includes('Electron'));
      await page.screenshot({ path: path.join(directory, 'about.png'), animations: 'disabled' });
      await about.screenshot({ path: path.join(directory, 'about-dialog.png'), animations: 'disabled' });
      await about.getByRole('button', { name: /^关\s*闭$/ }).click();
      await about.waitFor({ state: 'hidden' });
    });
    await check('输入框选区、复制剪切粘贴及只读菜单', async () => {
      const input = page.getByLabel('用户名', { exact: true });
      await input.fill('alpha beta');
      await input.evaluate(element => { const field = element as HTMLInputElement; field.focus(); field.setSelectionRange(6, 10); });
      await bar.getByRole('menuitem', { name: '关于', exact: true }).click();
      const about = page.getByRole('dialog', { name: '关于 DBForester' });
      await about.locator(':focus').waitFor({ state: 'attached' });
      await page.keyboard.press('Escape');
      await about.waitFor({ state: 'hidden' });
      assert.deepEqual(await input.evaluate((field: HTMLInputElement) =>
        [field === document.activeElement, field.selectionStart, field.selectionEnd]), [true, 6, 10]);
      await menu('编辑', '复制');
      await until(async () => (await runtime.application!.evaluate(({ clipboard }) => clipboard.readText())) === 'beta');
      await menu('编辑', '剪切');
      await until(async () => (await input.inputValue()) === 'alpha ');
      await menu('编辑', '粘贴');
      await until(async () => (await input.inputValue()) === 'alpha beta');
      await menu('编辑', '撤销');
      await until(async () => (await input.inputValue()) === 'alpha ');
      await menu('编辑', '重做');
      await until(async () => (await input.inputValue()) === 'alpha beta');
      await input.evaluate(element => { const field = element as HTMLInputElement; field.focus(); field.setSelectionRange(6, 10); });
      await bar.getByRole('menuitem', { name: '编辑', exact: true }).click();
      await page.keyboard.press('Control+C');
      await closedMenus();
      await until(async () => (await runtime.application!.evaluate(({ clipboard }) => clipboard.readText())) === 'beta');
      assert(await input.evaluate(element => element === document.activeElement));
      await input.evaluate(element => { (element as HTMLInputElement).readOnly = true; element.focus(); });
      await bar.getByRole('menuitem', { name: '编辑', exact: true }).click();
      assert.equal(await popup().getByRole('menuitem', { name: /^粘贴/ }).getAttribute('aria-disabled'), 'true');
      assert.equal(await popup().getByRole('menuitem', { name: /^剪切/ }).getAttribute('aria-disabled'), 'true');
      await page.keyboard.press('Escape');
      await input.evaluate(element => { (element as HTMLInputElement).readOnly = false; });
    });
    await check('F10、方向键、Esc 与菜单外部关闭', async () => {
      await page.keyboard.press('F10');
      await until(() => bar.getByRole('menuitem', { name: '应用', exact: true }).evaluate(element => element === document.activeElement));
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowDown');
      await popup().getByRole('menuitem', { name: /^撤销/ }).waitFor();
      await page.keyboard.press('ArrowRight');
      await popup().getByRole('menuitem', { name: /^实际大小/ }).waitFor();
      await until(() => popup().getByRole('menuitem', { name: /^实际大小/ }).evaluate(element => element === document.activeElement));
      await page.keyboard.press('Enter');
      await closedMenus();
      await bar.getByRole('menuitem', { name: '编辑', exact: true }).click();
      await page.keyboard.press('Escape');
      await closedMenus();
      await bar.getByRole('menuitem', { name: '应用', exact: true }).click();
      await page.getByRole('heading', { name: '创建管理员', exact: true }).click();
      await closedMenus();
    });
    const binaries = await directories();
    fixtures = new Fixtures(path.join(directory, 'mongo'), binaries.mongo);
    const mongo = await fixtures.standalone();
    await mongo.client.db('chrome_verify').collection<{ _id: number }>('records').insertOne({ _id: 1 });
    const password = randomBytes(20).toString('hex');
    await page.getByLabel('用户名', { exact: true }).fill('chrome-admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByLabel('确认密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '创建管理员并登录', exact: true }).click();
    await page.getByRole('menuitem', { name: '连接管理', exact: false }).waitFor();
    const http = new HttpClient(runtime.url);
    await http.call('POST', '/api/auth/login', { username: 'chrome-admin', password });
    await createConnection(http, mongo.uri, '顶部栏验收');
    await page.reload();
    await page.getByRole('menuitem', { name: '文档工作台', exact: false }).click();
    await page.locator('.dq-panel:visible .dq-filter-mode').getByRole('button',{name:'JSON'}).click();
    const editor = page.getByRole('group', { name: '筛选条件', exact: true });
    const input = editor.locator('textarea').first();
    const checkEditorCopy = async (expected: string) => {
      await menu('编辑', '全选');
      // Wait for this copy to reach the clipboard, even if the previous text was identical.
      await runtime.application!.evaluate(({ clipboard }) => clipboard.writeText(''));
      await menu('编辑', '复制');
      await until(async () => (await runtime.application!.evaluate(({ clipboard }) => clipboard.readText())) === expected);
    };
    await check('Monaco 菜单与键盘编辑保留选区和撤销记录', async () => {
      await input.focus();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText('{"name":"chrome"}');
      await checkEditorCopy('{"name":"chrome"}');
      await runtime.application!.evaluate(({ clipboard }) => clipboard.writeText('{"name":"paste"}'));
      await menu('编辑', '粘贴');
      await checkEditorCopy('{"name":"paste"}');
      await menu('编辑', '撤销');
      await checkEditorCopy('{"name":"chrome"}');
      await menu('编辑', '重做');
      await checkEditorCopy('{"name":"paste"}');
      await input.focus();
      await page.keyboard.press('Control+Z');
      await checkEditorCopy('{"name":"chrome"}');
    });
    await check('展开编辑器内菜单与关于弹窗可操作', async () => {
      await editor.getByRole('button', { name: '展开编辑 筛选条件', exact: true }).click();
      const expanded = page.locator('dialog:modal');
      await expanded.waitFor();
      await expanded.locator('.desktop-titlebar').waitFor();
      await expanded.locator('textarea').first().focus();
      await checkEditorCopy('{"name":"chrome"}');
      await bar.getByRole('menuitem', { name: '编辑', exact: true }).click();
      await page.screenshot({ path: path.join(directory, 'expanded-menu.png'), animations: 'disabled' });
      assert(await popup().getByRole('menuitem', { name: /^撤销/ }).evaluate(element => {
        const bounds = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 2));
      }), '展开编辑器的菜单首行不应被 dialog 边界裁切');
      await page.keyboard.press('Escape');
      await closedMenus();
      await bar.getByRole('menuitem', { name: '关于', exact: true }).click();
      const about = page.getByRole('dialog', { name: '关于 DBForester' });
      await about.getByText('版本 ' + expectedVersion, { exact: true }).waitFor();
      await page.screenshot({ path: path.join(directory, 'expanded-about.png'), animations: 'disabled' });
      await about.getByRole('button', { name: /^关\s*闭$/ }).click();
      await about.waitFor({ state: 'hidden' });
      assert(await expanded.locator('textarea').first().evaluate(field => field === document.activeElement));
      await expanded.getByRole('button', { name: '收起 筛选条件', exact: true }).click();
      await page.locator('dialog:modal').waitFor({ state: 'hidden' });
      await bar.waitFor();
    });
    await check('全屏切换、最小化与工作台关于入口', async () => {
      await menu('窗口', '进入全屏');
      await until(() => runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen()));
      await bar.waitFor();
      await menu('窗口', '退出全屏');
      await until(async () => !(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())));
      await menu('窗口', '最小化');
      await until(() => runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()));
      await runtime.application!.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.restore(); win.show(); win.focus(); });
      await bar.getByRole('menuitem', { name: '关于', exact: true }).click();
      const about = page.getByRole('dialog', { name: '关于 DBForester' });
      await about.getByText('版本 ' + expectedVersion, { exact: true }).waitFor();
      const details = await about.locator('dl').innerText();
      await about.getByRole('button', { name: /^关\s*闭$/ }).click();
      await about.waitFor({ state: 'hidden' });
      await page.locator('.sidebar-bottom').getByRole('menuitem', { name: '设置' }).click();
      await about.getByText('版本 ' + expectedVersion, { exact: true }).waitFor();
      assert.equal(await about.locator('dl').innerText(), details);
      await about.getByRole('region', { name: '版本更新' }).waitFor();
      await about.locator(':focus').waitFor({ state: 'attached' });
      await page.screenshot({ path: path.join(directory, 'settings-about.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await about.waitFor({ state: 'hidden' });
      await page.screenshot({ path: path.join(directory, 'workspace.png'), animations: 'disabled' });
    });
    assert.deepEqual(errors, []);
  }
} catch (error) {
  process.exitCode = 1; console.error(error);
  await runtime.page?.screenshot({ path: path.join(directory, 'failure.png'), animations: 'disabled' }).catch(() => {});
} finally {
  if (clipboardSaved) await runtime.application?.evaluate(async ({ clipboard }) => {
    const saved = (globalThis as any).__chromeClipboard;
    if (saved.length) await clipboard.write(saved); else clipboard.clear();
    delete (globalThis as any).__chromeClipboard;
  }).catch(() => {});
  await runtime.close().catch(error => { process.exitCode = 1; console.error(error); });
  await fixtures?.close();
  await fs.writeFile(path.join(directory, 'chrome-results.json'), JSON.stringify({ status: process.exitCode ? 'failed' : 'passed', executable,
    deviceScaleFactor: scale ?? 'system', displays, layouts, scaleScope: scale ? 'Electron device-scale-factor 模拟；未修改系统 DPI' : '当前实际系统 DPI', records, errors }, null, 2));
  console.log('验收记录：' + directory);
}
