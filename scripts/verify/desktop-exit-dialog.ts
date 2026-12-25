import { pendingToolEdit } from './pending-edit-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { GridFSBucket } from 'mongodb';
import { chromium, type Page } from 'playwright';
import type { DesktopBridge } from '../../src/shared/desktop.js';
import { resource, target } from '../desktop/resources.js';
import { DesktopRuntime, simulatedUpdateVersion } from './desktop-runtime.js';
import { BrowserJourney } from './browser-journey.js';
import { Fixtures, Service, HttpClient, createConnection, directories, execute, port, root, until } from './harness.js';

type DesktopWindow = Window & { dbForesterDesktop: DesktopBridge };
const directory = path.join(root, 'artifacts/desktop-exit-dialog', 'run-' + Date.now());
await fs.mkdir(directory, { recursive: true });
const runtime = new DesktopRuntime(path.join(directory, 'desktop-home'), createRequire(import.meta.url)('electron'), [root, '--force-device-scale-factor=1']);
const binaries = await directories({ fallbackTools: () => path.join(resource(target()).tools, 'bin') });
const fixtures = new Fixtures(path.join(directory, 'mongo'), binaries.mongo);
const web = new Service(path.join(directory, 'web'), binaries.tools, await port(), 'web');
const records: Record<string, unknown>[] = [];
const errors: string[] = [];
let p: Page, prompt: Page, current = 'setup';
async function shot(name: string) {
  await p.waitForTimeout(350);
  const output = path.join(directory, name + '.png');
  await (prompt && !prompt.isClosed() ? prompt : p).screenshot({ path: output });
}
async function check(name: string, action: () => Promise<void>) {
  current = name; await action(); records.push({ name, status: 'passed' }); console.log('PASS ' + name);
}
async function quitFromAcceleratorMenu() {
  const accelerator = await runtime.application!.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()!.items[0].submenu!.items.find(item => item.label === '退出')!;
    (item.click as () => void)();
    return item.accelerator;
  });
  assert.equal(accelerator, 'CmdOrCtrl+Q');
}
async function requestQuit() { await runtime.application!.evaluate(({ app }) => app.quit()); }
const exit = () => prompt.getByRole('dialog', { name: '退出 DBForester？', exact: true });
async function waitExit() {
  prompt = await runtime.promptPage('退出 DBForester？');
  await exit().waitFor();
  await until(() => exit().getByRole('button', { name: '继续使用' }).evaluate(element => document.activeElement === element));
}
async function cancel() {
  await runtime.dismissPrompt(prompt, '继续使用');
}
async function escapeExit() {
  await prompt.keyboard.press('Escape').catch(error => { if (!prompt.isClosed()) throw error; });
  if (prompt === p) await exit().waitFor({ state: 'hidden' });
  else await until(async () => prompt.isClosed());
}
async function state() { return p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getExitState()); }
async function prepareUpdateBackend(version: string) {
  // Keep nested functions out of tsx's keepNames transform across the Electron boundary.
  await runtime.application!.evaluate(new Function('electron', 'receipt', `
    globalThis.installReceipt = receipt;
    const { DesktopUpdates } = process.getBuiltinModule('module').createRequire(electron.app.getAppPath() + '/package.json')('./dist/desktop/desktop/update-controller.js');
    const descriptor = Object.getOwnPropertyDescriptor(DesktopUpdates.prototype, 'state');
    globalThis.updateDescriptor = descriptor;
    Object.defineProperty(DesktopUpdates.prototype, 'state', { configurable: true, get() { globalThis.testUpdates = this; return descriptor.get.call(this); } });
  `) as (electron: typeof import('electron'), receipt: string) => void, path.join(directory, 'install-callback.json'));
  await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState());
  await runtime.application!.evaluate(new Function('electron', 'version', `
    const { app } = electron;
    const { DesktopUpdates } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/update-controller.js');
    Object.defineProperty(DesktopUpdates.prototype, 'state', globalThis.updateDescriptor);
    const updates = globalThis.testUpdates;
    updates.backend = {
      check: async () => ({ version, available: true }),
      download: async (progress, signal) => { progress(35); await new Promise(resolve => { globalThis.finishUpdateDownload = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); }); },
      install: () => {
        globalThis.installed = true;
        const { service } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
        let serviceAlive = false;
        try { process.kill(service.processId, 0); serviceAlive = true; } catch {}
        process.getBuiltinModule('fs').writeFileSync(globalThis.installReceipt, JSON.stringify({ called: true, serviceAlive }));
        app.quit();
      },
    };
    updates.set({ status: 'idle' });
  `) as (electron: typeof import('electron'), version: string) => void, version);
}
async function nativeFixture() {
  await runtime.application!.evaluate(({ dialog }) => {
    (globalThis as any).nativeCalls = [];
    dialog.showMessageBox = async (_owner, options?) => {
      (globalThis as any).nativeCalls.push(options ?? _owner);
      return new Promise(resolve => { (globalThis as any).nativeDecision = (response: number) => resolve({ response, checkboxChecked: false }); });
    };
  });
}
async function nativeCalls() { return runtime.application!.evaluate(() => (globalThis as any).nativeCalls.length as number); }
async function dismissNative() { await runtime.application!.evaluate(() => (globalThis as any).nativeDecision(0)); await until(async () => (await state()).request === null); await p.waitForTimeout(100); }
try {
  const mongo = await fixtures.replica('exitReview');
  await mongo.client.db('exit_review').collection('records').insertOne({ marker: 'saved' });
  p = await runtime.start(); p.setDefaultTimeout(15000);
  p.on('pageerror', error => errors.push(error.message));
  const currentVersion = await runtime.application!.evaluate(({ app }) => app.getVersion());
  const updateVersion = simulatedUpdateVersion(currentVersion);
  console.log(`模拟桌面更新：${currentVersion} → ${updateVersion}`);
  const password = randomBytes(20).toString('hex');
  let http = new HttpClient(runtime.url);
  const instance = JSON.parse(await fs.readFile(path.join(runtime.home, 'data/instance.json'), 'utf8'));
  await http.call('POST', '/api/auth/setup', { username: 'exit-owner', password, setup_token: instance.bootstrapToken });
  const cid = await createConnection(http, mongo.uri, '退出验收连接'), base = '/api/connections/' + cid;
  await p.goto(runtime.url);
  await p.getByLabel('用户名', { exact: true }).fill('exit-owner');
  await p.getByLabel('密码', { exact: true }).fill(password); await p.getByRole('button', { name: /^登\s*录$/ }).click();
  await p.locator('#resource-database').waitFor();
  const ui = new BrowserJourney(runtime.browser(), p, runtime.url, mongo.client, mongo.client, { folder: directory, standalone: mongo.uri, replica: mongo.uri }, runtime.download.bind(runtime));
  ui.connectionId = cid; ui.connectionName = '退出验收连接';
  await p.locator('#resource-database').fill('exit_review'); await p.locator('#resource-database').press('Enter');
  await p.locator('#resource-collection').fill('records'); await p.locator('#resource-collection').press('Enter');
  await pendingToolEdit(p);
  await ui.nav('文档工作台', 'documents');
  await ui.edit('筛选条件', '{ "marker": "draft" }');

  await p.waitForLoadState('networkidle');
  await check('仅真实任务配置编辑、默认取消焦点、遮罩和取消保留内容', async () => {
    await requestQuit(); await waitExit();
    assert.deepEqual(await exit().locator('.desktop-exit-impacts li').allTextContents(), ['1 项待处理编辑将在退出后清空']);
    assert.equal(await exit().locator('.desktop-exit-note').count(), 0);
    await prompt.keyboard.press('F10');
    assert(await exit().getByRole('button', { name: '继续使用' }).evaluate(element => document.activeElement === element));
    await prompt.keyboard.press('Tab');
    assert(await exit().getByRole('button', { name: '退出应用', exact: true }).evaluate(element => document.activeElement === element));
    await prompt.keyboard.press('Shift+Tab');
    await shot('draft-default');
    await p.mouse.click(8, 120); assert(await exit().isVisible());
    await cancel();
    assert(await p.evaluate(() => document.documentElement.dataset.workspaceDirty === 'true'));
  });
  await check('菜单及快捷键绑定、重复触发与过期响应', async () => {
    await p.getByRole('menuitem', { name: '应用', exact: true }).click();
    await p.getByRole('menuitem', { name: /^退出/ }).click();
    await waitExit(); const id = (await state()).request!.id;
    await requestQuit(); await quitFromAcceleratorMenu();
    assert.equal((await state()).request?.id, id);
    assert.equal(await exit().count(), 1);
    if (process.platform === 'win32') {
      assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(win => win.isModal()).length), 1);
      assert.equal(await p.evaluate(id => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit(id, 'confirm'), id), false);
    }
    await escapeExit();
    assert.equal(await p.evaluate(id => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit(id, 'confirm'), id), false);
    await quitFromAcceleratorMenu(); await waitExit();
    assert.notEqual((await state()).request?.id, id);
    assert(await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit('invalid', 'quit' as never).then(() => false, () => true)));
    assert(await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit({} as never, 'confirm').then(() => false, () => true)));
    await runtime.dismissPrompt(prompt, process.platform === 'win32' ? '关闭' : 'Close');
  });
  await check('关于与全屏 JSON 编辑器之上显示、Esc 不关闭底层', async () => {
    await p.getByRole('button', { name: '展开编辑 筛选条件', exact: true }).click();
    await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('about'));
    await p.getByRole('dialog', { name: /关于 DBForester/ }).waitFor();
    await requestQuit(); await waitExit();
    if (process.platform === 'win32') assert(await runtime.application!.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(win => win.isModal() && !win.getParentWindow()!.isEnabled())));
    else assert(await exit().evaluate(element => !!element.closest('dialog:modal')));
    await shot('json-about-layer');
    await escapeExit();
    assert(await p.getByRole('dialog', { name: /关于 DBForester/ }).isVisible());
    assert.equal(await p.locator('dialog:modal').count(), 1);
    await p.getByRole('dialog', { name: /关于 DBForester/ }).getByRole('button', { name: /^关\s*闭$/ }).last().click();
    await p.getByRole('button', { name: '收起 筛选条件', exact: true }).click();
  });
  await check('任务抽屉上方显示且取消保留抽屉', async () => {
    await ui.nav('官方工具与任务', 'tools');
    await p.getByRole('button', { name: '新建任务', exact: false }).click();
    await requestQuit(); await waitExit(); await shot('task-drawer-layer'); await cancel();
    const drawer = p.getByRole('dialog', { name: '新建任务', exact: true });
    assert(await drawer.isVisible());
    await drawer.getByRole('button', { name: /^关\s*闭$/ }).last().click();
  });
  await check('退出确认期间再次关闭不绕过风险核对', async () => {
    await requestQuit(); await waitExit(); const old = (await state()).request!.id;
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.close());
    if(process.platform==='win32'){
      assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.isVisible()),true);
      assert.equal((await state()).request?.id,old);
      await cancel();
    }else assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.isVisible()),false);
    assert.equal((await state()).request, null);
    assert.equal(await p.evaluate(id => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit(id, 'confirm'), old), false);
    await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('restore'));
    assert((await fetch(runtime.url + '/health')).ok);
  });
  const task = await http.call('POST', base + '/jobs', { tool: 'mongostat', options: { rowcount: 1000, interval: 1 } });
  const running = await until(async () => { const job = (await http.call('GET', base + '/jobs/' + task.id)).job; return job.process_id ? job : false; });
  const transaction = await http.call('POST', base + '/contexts', { database: 'exit_review', kind: 'transaction' });
  await execute(http, cid, 'exit_review', { insert: 'records', documents: [{ marker: 'uncommitted' }] }, { context_id: transaction.context_id });
  const subscription = await http.call('POST', base + '/contexts', { database: 'exit_review', collection: 'records', kind: 'change_stream' });
  await http.call('POST', base + '/contexts', { database: 'exit_review', kind: 'session' });
  await check('真实任务、事务、订阅和会话分别显示，取消后继续运行', async () => {
    await requestQuit(); await waitExit();
    for (const text of ['1 个运行任务将停止', '1 个会话或游标将关闭', '1 个未提交事务将回滚', '1 个订阅将停止']) await exit().getByText(text, { exact: true }).waitFor();
    assert((await exit().innerText()).includes('已完成的写入不会撤销'));
    await shot('active-work-default'); await cancel();
    assert.equal((await http.call('GET', base + '/jobs/' + task.id)).job.state, 'running');
    const contexts = (await http.call('GET', base + '/contexts')).contexts;
    assert(contexts.some((context: any) => context.id === transaction.context_id && context.transaction_active));
    assert(contexts.some((context: any) => context.id === subscription.context_id));
  });
  await check('执行请求、长内容、最小窗口和 125% 缩放', async () => {
    // Keep an actual find request running while the dialog samples activity.
    await mongo.client.db('admin').command({ configureFailPoint: 'failCommand', mode: { times: 1 }, data: { failCommands: ['find'], blockConnection: true, blockTimeMS: 6000 } });
    const query = execute(http, cid, 'exit_review', { find: 'records', filter: {}, batchSize: 1 });
    await p.waitForTimeout(500);
    await requestQuit(); await waitExit();
    await exit().getByText(/个数据库操作完成后退出/).waitFor();
    for (const size of [{ width: 1000, height: 700, zoom: 1, name: 'minimum' }, { width: 1000, height: 700, zoom: 1.25, name: 'minimum-125' }]) {
      await runtime.application!.evaluate(({ BrowserWindow }, size) => { const w = BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!; w.setSize(size.width, size.height); w.webContents.setZoomFactor(size.zoom); }, size);
      await p.waitForTimeout(350);
      const bounds = await exit().getByRole('button', { name: '退出应用', exact: true }).boundingBox();
      const viewport = await prompt.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      assert(bounds && bounds.y + bounds.height < viewport.height && bounds.x + bounds.width < viewport.width);
      assert.equal(await prompt.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await shot(size.name);
    }
    await cancel(); await query;
    await runtime.application!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!; w.setSize(1440, 1000); w.webContents.setZoomFactor(1); });
  });
  await check('未知活动状态明确显示并可取消', async () => {
    await runtime.application!.evaluate(({ app }) => {
      const { service } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      (globalThis as any).originalActivity = service.activity;
      service.activity = async () => { throw new Error('isolated status failure'); };
    });
    try { await requestQuit(); await waitExit(); await exit().getByText('无法确认当前活动状态', { exact: true }).waitFor(); await shot('unknown-state'); await cancel(); }
    finally { await runtime.application!.evaluate(({ app }) => {
      const { service } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      service.activity = (globalThis as any).originalActivity;
    }); }
  });
  await check('确认后禁用重复操作，准备失败恢复按钮并拒绝旧响应', async () => {
    await runtime.application!.evaluate(({ BrowserWindow }) => {
      const cookies = BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.webContents.session.cookies;
      (globalThis as any).flush = cookies.flushStore;
      cookies.flushStore = () => new Promise((_resolve, reject) => { (globalThis as any).rejectFlush = () => reject(new Error('isolated flush failure')); });
    });
    await requestQuit(); await waitExit(); const old = (await state()).request!.id;
    await exit().getByRole('button', { name: '退出应用', exact: true }).click();
    await exit().getByRole('button', { name: '正在退出…', exact: true }).waitFor();
    assert(await exit().getByRole('button', { name: '继续使用' }).isDisabled());
    await prompt.keyboard.press('Escape'); assert(await exit().isVisible()); await shot('stopping');
    await runtime.application!.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.webContents.session.cookies.flushStore = (globalThis as any).flush;
      (globalThis as any).rejectFlush();
    });
    await waitExit(); await exit().getByText('退出准备未完成，请重试。你也可以继续使用应用。', { exact: true }).waitFor();
    assert.notEqual((await state()).request?.id, old);
    assert.equal(await p.evaluate(id => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit(id, 'confirm'), old), false);
    await shot('preparation-error'); await cancel();
  });
  await check('两秒未收到展示回执退回原生确认，过期回执和确认均无效', async () => {
    await nativeFixture();
    await runtime.application!.evaluate(({ app }) => {
      const { exitDialog } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      (globalThis as any).originalRespond = exitDialog.respond;
      exitDialog.respond = () => false;
    });
    const start = Date.now(); await requestQuit(); await waitExit();
    const old = (await state()).request!.id;
    await until(async () => await nativeCalls() === 1);
    assert(Date.now() - start >= 1900);
    assert.equal((await state()).request, null);
    await runtime.application!.evaluate(({ app }) => {
      const { exitDialog } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      exitDialog.respond = (globalThis as any).originalRespond;
    });
    for (const action of ['shown', 'confirm'] as const) assert.equal(await p.evaluate(({ id, action }) => (window as unknown as DesktopWindow).dbForesterDesktop.respondToExit(id, action), { id: old, action }), false);
    await p.waitForTimeout(2100); assert.equal(await nativeCalls(), 1);
    const options = await runtime.application!.evaluate(() => ({ defaultId: (globalThis as any).nativeCalls[0].defaultId, buttons: (globalThis as any).nativeCalls[0].buttons }));
    assert.equal(options.defaultId, 0); assert.deepEqual(options.buttons, ['继续使用', '退出应用']);
    await dismissNative();
  });
  await check('界面未就绪及渲染器无响应使用原生兜底', async () => {
    await nativeFixture();
    await runtime.application!.evaluate(({ app }) => {
      const { exitDialog } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      exitDialog.rendererLost(); app.quit();
    });
    await until(async () => await nativeCalls() === 1); assert.equal(await p.locator('.desktop-exit').count(), 0);
    await dismissNative(); // getExitState reconnects the actual UI.
    await requestQuit(); await waitExit();
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.emit('unresponsive'));
    await until(async () => await nativeCalls() === 2);
    await dismissNative();
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.emit('responsive'));
  });
  await check('更新下载与取消重启恢复待安装状态', async () => {
    // Exercise the real controller and main-process callback with an isolated download backend.
    await prepareUpdateBackend(updateVersion);
    await runtime.application!.evaluate(() => {
      const { backend } = (globalThis as any).testUpdates;
      const check = backend.check;
      backend.check = async () => { backend.check = check; throw new Error('isolated update error'); };
    });
    await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('about'));
    const about = p.getByRole('dialog', { name: /关于 DBForester/ });
    const update = about.locator('.desktop-update');
    await update.getByRole('button', { name: '检查更新' }).click();
    await update.getByRole('button', { name: /^重\s*试$/ }).click();
    await update.getByText(`发现新版本 ${updateVersion}`, { exact: true }).waitFor();
    await update.getByRole('button', { name: '下载更新' }).click();
    await update.getByText('35%').waitFor();
    await update.getByRole('button', { name: '取消下载' }).click();
    await update.getByRole('button', { name: '下载更新' }).click();
    await update.getByText('35%').waitFor();
    assert(await update.evaluate(element => {
      const button = element.querySelector('button')!.getBoundingClientRect();
      const progress = element.querySelector('.ant-progress')!.getBoundingClientRect();
      return Math.abs(button.height - 32) < 1 && (progress.top >= button.bottom || progress.bottom <= button.top);
    }));
    await requestQuit(); await waitExit(); await exit().getByText('正在下载的更新将取消', { exact: true }).waitFor(); await shot('update-download'); await cancel();
    assert.equal(await p.evaluate(async () => (await (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState()).status), 'downloading');
    await runtime.application!.evaluate(() => (globalThis as any).finishUpdateDownload());
    await until(() => p.evaluate(async () => (await (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState()).status === 'downloaded'));
    await about.getByRole('button', { name: '重启并更新', exact: true }).click();
    prompt = await runtime.promptPage('重启并更新 DBForester？');
    const restart = prompt.getByRole('dialog', { name: '重启并更新 DBForester？', exact: true });
    await until(() => restart.getByRole('button', { name: '稍后更新' }).evaluate(element => document.activeElement === element));
    await shot('restart-update'); await runtime.dismissPrompt(prompt, '稍后更新');
    await until(() => p.evaluate(async () => (await (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState()).status === 'downloaded'));
    assert.equal(await runtime.application!.evaluate(() => (globalThis as any).installed), undefined);
    await about.getByRole('button', { name: /^关\s*闭$/ }).last().click();
  });
  await check('真实文件下载提示，取消退出不取消下载', async () => {
    const bucket = new GridFSBucket(mongo.client.db('exit_review'));
    const stream = bucket.openUploadStream('exit-review.bin'); const finished = once(stream, 'finish'); stream.end(Buffer.alloc(8 * 1024 * 1024, 7)); await finished;
    await runtime.application!.evaluate(({ BrowserWindow }, file) => {
      const contents = BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.webContents;
      contents.session.once('will-download', (_event, item) => { item.setSavePath(file); item.pause(); (globalThis as any).pausedDownload = item; item.once('done', (_event, state) => { (globalThis as any).downloadState = state; }); });
    }, path.join(directory, 'download.bin'));
    await p.evaluate(url => { const link = document.createElement('a'); link.href = url; link.download = ''; document.body.append(link); link.click(); link.remove(); }, runtime.url + base + '/gridfs/' + encodeURIComponent(JSON.stringify({ $oid: stream.id.toString() })) + '?database=exit_review');
    await until(() => runtime.application!.evaluate(() => !!(globalThis as any).pausedDownload));
    await requestQuit(); await waitExit(); await exit().getByText('1 个文件下载将取消', { exact: true }).waitFor(); await shot('file-download'); await cancel();
    assert(await runtime.application!.evaluate(() => (globalThis as any).pausedDownload.isPaused()));
    await runtime.application!.evaluate(() => (globalThis as any).pausedDownload.resume());
    await until(() => runtime.application!.evaluate(() => (globalThis as any).downloadState === 'completed'));
  });
  await check('实际确认退出清理任务、会话、订阅并回滚事务', async () => {
    await runtime.close();
    await until(async () => { try { process.kill(running.process_id, 0); return false; } catch { return true; } });
    assert.equal(await mongo.client.db('exit_review').collection('records').countDocuments({ marker: 'uncommitted' }), 0);
    assert.equal(await mongo.client.db('exit_review').collection('records').countDocuments({ marker: 'saved' }), 1);
    p = await runtime.start(); p.setDefaultTimeout(15000);
    http = new HttpClient(runtime.url); await http.call('POST', '/api/auth/login', { username: 'exit-owner', password });
    await p.getByRole('button', { name: 'exit-owner', exact: false }).waitFor();
    assert.equal((await http.call('GET', base + '/jobs/' + task.id)).job.state, 'cancelled');
    assert.equal((await http.call('GET', base + '/contexts')).contexts.length, 0);
    assert.notEqual(await p.evaluate(() => document.documentElement.dataset.workspaceDirty), 'true');
  });
  await check('更新确认在停止服务后调用安装，普通退出不安装', async () => {
    assert.equal(await fs.access(path.join(directory, 'install-callback.json')).then(() => true, () => false), false);
    await prepareUpdateBackend(updateVersion);
    await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runUpdateCommand('check'));
    await p.evaluate(() => { void (window as unknown as DesktopWindow).dbForesterDesktop.runUpdateCommand('download'); });
    await until(() => runtime.application!.evaluate(() => !!(globalThis as any).finishUpdateDownload));
    await runtime.application!.evaluate(() => (globalThis as any).finishUpdateDownload());
    await until(() => p.evaluate(async () => (await (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState()).status === 'downloaded'));
    await pendingToolEdit(p);
    await p.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('about'));
    await p.getByRole('dialog', { name: /关于 DBForester/ }).getByRole('button', { name: '重启并更新', exact: true }).click();
    prompt = await runtime.promptPage('重启并更新 DBForester？');
    const restart = prompt.getByRole('dialog', { name: '重启并更新 DBForester？', exact: true });
    await restart.getByText('1 项待处理编辑将在退出后清空', { exact: true }).waitFor();
    const stopped = once(runtime.launched!, 'exit');
    await restart.getByRole('button', { name: '重启并更新', exact: true }).click();
    await stopped;
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'install-callback.json'), 'utf8')), { called: true, serviceAlive: false });
    assert.equal(await fetch(runtime.url + '/health').then(() => true, () => false), false);
    p = await runtime.start(); p.setDefaultTimeout(15000);
    await p.getByRole('button', { name: 'exit-owner', exact: false }).waitFor();
  });
  await check('服务失效时作废已展示弹窗并回退原生确认', async () => {
    await pendingToolEdit(p); await requestQuit(); await waitExit(); await nativeFixture();
    await runtime.application!.evaluate(({ app, dialog }) => {
      const { service } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      dialog.showErrorBox = () => {};
      process.kill(service.processId, 'SIGKILL');
    });
    await until(async () => await nativeCalls() === 1);
    assert.equal(await runtime.application!.evaluate(({ app }) => {
      const { exitDialog } = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')('./dist/desktop/desktop/main.js');
      return exitDialog.state.request;
    }), null);
    await runtime.application!.evaluate(() => (globalThis as any).nativeDecision(0));
    await p.waitForTimeout(100);
    await runtime.close("after-service-crash");
    p = await runtime.start(); p.setDefaultTimeout(15000);
    await p.getByRole('button', { name: 'exit-owner', exact: false }).waitFor();
  });
  await check('无待处理事项直接退出', async () => {
    await p.waitForLoadState('networkidle');
    const appeared: string[] = [];
    await p.exposeFunction('unexpectedExit', () => appeared.push('dialog'));
    const track = () => appeared.push('unexpected window');
    if (process.platform === 'win32') runtime.application!.on('window', track);
    await p.evaluate(() => { new MutationObserver(() => { if (document.querySelector('.desktop-exit')) void (window as any).unexpectedExit(); }).observe(document.body, { childList: true, subtree: true }); });
    await runtime.close(); assert.deepEqual(appeared, []);
  });
  await check('普通 Web 不注册桌面桥接或退出弹窗', async () => {
    await web.start();
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await page.goto(web.url); await page.getByRole('button', { name: '创建管理员并登录' }).waitFor();
      assert.equal(await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop), undefined);
      assert.equal(await page.locator('.desktop-exit').count(), 0);
      await page.screenshot({ path: path.join(directory, 'web-unaffected.png') });
    } finally { await browser.close(); }
  });
  assert.deepEqual(errors, []);
} catch (error) {
  process.exitCode = 1; records.push({ name: current, status: 'failed', error: String(error) }); console.error(error);
  if (runtime.page && !runtime.page.isClosed()) await shot('failure').catch(() => {});
} finally {
  await runtime.application?.evaluate(({ BrowserWindow }) => {
    if ((globalThis as any).flush) BrowserWindow.getAllWindows().find(win => !win.getParentWindow())!.webContents.session.cookies.flushStore = (globalThis as any).flush;
    (globalThis as any).rejectFlush?.();
    (globalThis as any).finishUpdateDownload?.();
  }).catch(() => {});
  await runtime.close().catch(error => { process.exitCode = 1; console.error(error); });
  await web.close(); await fixtures.close();
  const result = { status: process.exitCode ? 'failed' : 'passed', directory, records, rendererErrors: errors, limits: ['macOS/Linux 未实机验证', '更新使用隔离后端验证确认流程，未执行安装包安装', '原生兜底通过故障注入检查调用和响应'] };
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  await fs.writeFile(path.join(root, 'artifacts/desktop-exit-dialog/result.json'), JSON.stringify(result, null, 2));
  console.log('验收记录：' + directory);
}
