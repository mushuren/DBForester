import { pendingToolEdit } from './pending-edit-fixture.js';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Platform, Arch, type Configuration } from 'electron-builder';
import { type Page } from 'playwright';
import { windowsAppIcon, windowsInstallerOptions } from '../desktop/windows-installer.js';
import { buildDesktop } from '../desktop/windows-manifest.js';
import { resource, root } from '../desktop/resources.js';
import { confirmVisibleExit, DesktopRuntime } from './desktop-runtime.js';
import { installerDataFixture } from './installer-data.js';
import { assertShortcut, shortcutPaths } from './windows-shortcuts.js';
import { port } from './harness.js';
import type { DesktopBridge } from '../../src/shared/desktop.js';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('更新安装验收需要 Windows x64。');
type DesktopWindow = Window & { dbForesterDesktop: DesktopBridge };
const fixture = await installerDataFixture('updates');
const { id, productName, profile: home } = fixture;
const directory = path.join(root, 'artifacts/desktop', id);
const installDirectory = path.join(directory, '中文 安装路径');
const executable = path.join(installDirectory, productName + '.exe');
const launches = path.join(directory, 'launches.jsonl');
const records: string[] = [];
await fs.mkdir(directory, { recursive: true });
const output = path.join(directory, 'new');
let mode: 'valid' | 'same' | 'error' | 'slow' | 'corrupt' = 'valid';
const requests: string[] = [];
const server = createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url!, 'http://localhost').pathname).slice(1);
  requests.push(name);
  try {
    if (mode === 'error') { response.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Unavailable'); return; }
    if (name === 'latest.yml') {
      let text = await fs.readFile(path.join(output, name), 'utf8');
      if (mode === 'same') text = text.replace(/^version:.*$/m, 'version: 0.0.1');
      if (mode === 'corrupt') text = text.replace(/sha512:\s*\S+/g, 'sha512: ' + Buffer.alloc(64).toString('base64'));
      response.writeHead(200, { 'Content-Type': 'text/yaml', 'Cache-Control': 'no-store' }).end(text); return;
    }
    if (path.basename(name) !== name || !name.endsWith('.exe')) { response.writeHead(404).end(); return; }
    const file = path.join(output, name);
    const size = (await fs.stat(file)).size;
    response.writeHead(200, { 'Content-Length': size, 'Content-Type': 'application/octet-stream' });
    const stream = createReadStream(file, { highWaterMark: 64 * 1024 });
    response.on('close', () => stream.destroy());
    if (mode !== 'slow') { stream.pipe(response); return; }
    for await (const chunk of stream) {
      if (response.destroyed) break;
      response.write(chunk);
      if (mode === 'slow') await new Promise(resolve => setTimeout(resolve, 15));
    }
    response.end();
  } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
}).listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const source = { provider: 'generic' as const, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/` };
const sourceFile = path.join(root, 'dist/desktop/update-source.json');
const previousSource = await fs.readFile(sourceFile).catch(() => null);
const bootstrap = path.join(root, 'dist/desktop/update-check.cjs');
const restarted = path.join(directory, 'restarted.json');
await fs.writeFile(bootstrap, `const { app } = require('electron'); const fs = require('node:fs');
process.env.DBFORESTER_DESKTOP_HOME = ${JSON.stringify(home)};
fs.appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ version: app.getVersion(), pid: process.pid }) + '\\n');
if (app.getVersion() === '0.0.2') {
  app.on('browser-window-created', (_event, window) => {
    let checking = false;
    window.webContents.on('did-finish-load', async () => {
      if (checking || !window.webContents.getURL().startsWith('http://127.0.0.1:')) return;
      checking = true;
      const result = { executable: app.getPath('exe'), version: app.getVersion(), pid: process.pid, origin: new URL(window.webContents.getURL()).origin };
      try {
        const end = Date.now() + 60000;
        while (Date.now() < end) {
          if (await window.webContents.executeJavaScript('Array.from(document.querySelectorAll("button")).some(button => button.textContent.includes("update-admin"))')) break;
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        result.loggedIn = await window.webContents.executeJavaScript('Array.from(document.querySelectorAll("button")).some(button => button.textContent.includes("update-admin"))');
        result.info = await window.webContents.executeJavaScript('window.dbForesterDesktop.getInfo()');
        await window.webContents.executeJavaScript('window.dbForesterDesktop.runCommand("about")');
        await new Promise(resolve => setTimeout(resolve, 500));
        result.aboutVisible = await window.webContents.executeJavaScript('document.querySelector(".app-about-version").textContent.includes("0.0.2")');
        result.iconsLoaded = await window.webContents.executeJavaScript(
          '[".desktop-brand img", ".app-about-title img"].every(selector => { const icon = document.querySelector(selector); return icon?.naturalWidth > 0 && icon.getAttribute("src") === "/brand/icon.svg"; })'
        );
        fs.writeFileSync(${JSON.stringify(path.join(directory, 'updated.png'))}, (await window.webContents.capturePage()).toPNG());
      } catch (error) { result.error = String(error); }
      fs.writeFileSync(${JSON.stringify(restarted)}, JSON.stringify(result, null, 2));
      // The restarted overview can still have pending metadata requests.
      app.once('browser-window-created', (_event, prompt) => {
        if (!prompt.isModal() || prompt.getParentWindow() !== window) return;
        prompt.webContents.once('did-finish-load', () => {
          void prompt.webContents.executeJavaScript(${JSON.stringify('(' + confirmVisibleExit.toString() + ')()')}).catch(() => {});
        });
      });
      app.quit();
    });
  });
}
void import('./desktop/main.js');
`);
const { desktop, startMenu } = await shortcutPaths(productName);
async function exists(file: string) { return fs.access(file).then(() => true, () => false); }
async function run(file: string, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, windowsVerbatimArguments: true, stdio: 'inherit' });
    const timer = setTimeout(() => reject(new Error('验收进程超时')), 180000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`安装退出码：${code}`)); });
  });
}
async function until(condition: () => Promise<boolean>, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 150)); }
  throw new Error('等待验收状态超时');
}
async function check(name: string, action: () => Promise<void>) { await action(); await fixture.verifyBoth(); records.push(name); console.log('PASS ' + name); }
const runtime = new DesktopRuntime(home, executable);
let failed = false;
let oldInstaller = path.join(directory, 'old/DBForester-0.0.1-windows-x64-Setup.exe');
async function about(page: Page) {
  await page.getByRole('menuitem', { name: '关于', exact: true }).click();
  return page.getByRole('dialog', { name: '关于 DBForester' });
}
async function state(page: Page) { return page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.getUpdateState()); }
const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
try {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  for (const key of ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD']) delete process.env[key];
  await fs.writeFile(sourceFile, JSON.stringify(source));
  for (const [version, name] of [['0.0.1', 'old'], ['0.0.2', 'new']]) {
    const config: Configuration = {
      appId: 'org.dbforester.update-check.' + id, productName, executableName: productName,
      extraMetadata: { name: fixture.packageName, version, main: 'dist/desktop/update-check.cjs' },
      directories: { output: path.join(directory, name) }, electronVersion: manifest.devDependencies.electron,
      electronDist: path.join(root, 'node_modules/electron/dist'), npmRebuild: false, nodeGypRebuild: false,
      compression: 'store',
      icon: windowsAppIcon, asar: true, asarUnpack: ['**/*.node'],
      files: ['dist/desktop/**/*', 'dist/server/**/*', 'dist/web/**/*', 'package.json',
        '!**/*.map', '!node_modules/{antd,@ant-design,@monaco-editor,monaco-editor,react,react-dom}/**/*'],
      extraResources: [{ from: resource('win32-x64').tools, to: 'database-tools' }],
      publish: { ...source, channel: 'latest' }, win: { target: ['nsis'] },
      nsis: { ...windowsInstallerOptions(), shortcutName: productName },
    };
    const files = await buildDesktop({ projectDir: root, config, publish: 'never', targets: Platform.WINDOWS.createTarget('nsis', Arch.x64) });
    if (name === 'old') oldInstaller = files.find(file => file.endsWith('.exe'))!;
  }
  await fs.rm(restarted, { force: true });
  await check('独立标识的旧版安装到中文空格目录', async () => {
    await run(oldInstaller, ['/S', '/currentuser', '/D=' + installDirectory]);
    assert(await exists(desktop) && await exists(startMenu));
    await fs.unlink(desktop);
  });
  let page = await runtime.start();
  await check('登录前检查入口与非法更新命令防护', async () => {
    const dialog = await about(page);
    await dialog.getByRole('button', { name: '检查更新' }).waitFor();
    assert.deepEqual(await dialog.locator('dt').allTextContents(), ['系统', '构建时间', '提交标识']);
    assert.equal(requests.length, 0);
    const denied = await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runUpdateCommand('openExternal' as never).then(() => false, () => true));
    assert(denied);
    await dialog.getByRole('button', { name: /^关\s*闭$/ }).click();
  });
  await page.getByLabel('用户名', { exact: true }).fill('update-admin');
  const password = randomBytes(20).toString('hex');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByLabel('确认密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '创建管理员并登录' }).click();
  // The unsaved task below needs a selected connection, but never runs a database command.
  await page.getByRole('menuitem', { name: '连接管理', exact: false }).click();
  await page.getByRole('button', { name: '新建连接' }).click();
  await page.getByLabel('连接名称', { exact: true }).fill('离线升级验收');
  await page.getByLabel('MongoDB URI', { exact: true }).fill(`mongodb://127.0.0.1:${await port()}/?directConnection=true`);
  await page.getByRole('button', { name: '仅保存', exact: true }).click();
  await page.getByRole('row').filter({ hasText: '离线升级验收' }).waitFor();
  const instance = await fs.readFile(path.join(home, 'data/instance.json'));
  let dialog = await about(page);
  await check('同版本、失败重试与发现更高版本', async () => {
    mode = 'same'; await dialog.getByRole('button', { name: '检查更新' }).click();
    await dialog.getByText('已是最新版本', { exact: true }).waitFor();
    await dialog.locator('button.ant-btn-loading').waitFor({ state: 'hidden' });
    mode = 'error'; await dialog.getByRole('button', { name: '检查更新' }).click();
    await dialog.getByRole('button', { name: /^重\s*试$/ }).waitFor();
    mode = 'valid'; await dialog.getByRole('button', { name: /^重\s*试$/ }).click();
    await dialog.getByText('发现新版本 0.0.2').waitFor();
    assert(!requests.some(name => name.endsWith('.exe')));
    await dialog.getByRole('button', { name: '暂不更新' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('.sidebar-bottom').getByRole('menuitem', { name: '设置' }).click();
    await dialog.getByText('发现新版本 0.0.2').waitFor();
  });
  await check('下载关闭窗口后继续、托盘恢复和取消下载', async () => {
    mode = 'slow'; await dialog.getByRole('button', { name: '下载更新' }).click();
    await until(async () => (await state(page)).status === 'downloading');
    await page.evaluate(() => { void (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('quit'); });
    const prompt = await runtime.promptPage('退出 DBForester？');
    const exit = prompt.getByRole('dialog', { name: '退出 DBForester？', exact: true });
    await exit.getByText('正在下载的更新将取消', { exact: true }).waitFor();
    await runtime.dismissPrompt(prompt, '继续使用');
    assert.equal((await state(page)).status, 'downloading');
    await runtime.preferTray();
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
    assert.equal((await state(page)).status, 'downloading');
    await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runCommand('restore'));
    await dialog.getByRole('button', { name: '取消下载' }).click();
    await dialog.getByRole('button', { name: '下载更新' }).waitFor();
  });
  await check('真实下载校验失败后重新检查和下载', async () => {
    mode = 'corrupt';
    await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runUpdateCommand('check'));
    await dialog.getByRole('button', { name: '下载更新' }).click();
    await dialog.getByText('更新包校验失败，请重新下载。').waitFor({ timeout: 120000 });
    assert.equal(await dialog.getByRole('button', { name: '重启并更新' }).count(), 0);
    mode = 'valid';
    await page.evaluate(() => (window as unknown as DesktopWindow).dbForesterDesktop.runUpdateCommand('check'));
    mode = 'valid'; await dialog.getByRole('button', { name: '下载更新' }).click();
    await dialog.getByRole('button', { name: '重启并更新' }).waitFor({ timeout: 120000 });
    await page.screenshot({ path: path.join(directory, 'downloaded.png'), animations: 'disabled' });
  });
  await check('稍后及普通退出不安装更新', async () => {
    await dialog.getByRole('button', { name: /^稍\s*后$/ }).click();
    await runtime.close();
    const history = (await fs.readFile(launches, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert(history.every(item => item.version === '0.0.1'));
    page = await runtime.start(); await page.getByRole('button', { name: 'update-admin', exact: false }).waitFor();
    dialog = await about(page); await dialog.getByRole('button', { name: '检查更新' }).click();
    await dialog.getByRole('button', { name: '下载更新' }).click();
    await dialog.getByRole('button', { name: '重启并更新' }).waitFor({ timeout: 120000 });
  });
  await check('拒绝未保存内容确认后继续使用旧版', async () => {
    await pendingToolEdit(page); dialog = await about(page);
    await dialog.getByRole('button', { name: '重启并更新' }).click();
    await runtime.dismissPrompt(await runtime.promptPage('重启并更新 DBForester？'), '稍后更新');
    await until(async () => (await state(page)).status === 'downloaded');
    assert((await fetch(runtime.url + '/health')).ok);
  });
  await check('实际更新安装并从原安装目录自动启动新版，保留登录、数据及快捷方式', async () => {
    await pendingToolEdit(page); dialog = await about(page);
    await dialog.getByRole('button', { name: '重启并更新' }).click();
    const prompt = await runtime.promptPage('重启并更新 DBForester？');
    await prompt.getByRole('button', { name: '重启并更新', exact: true }).click();
    await until(async () => (await fs.readFile(launches, 'utf8')).includes('"version":"0.0.2"'), 120000);
    await until(() => exists(restarted), 90000);
    const result = JSON.parse(await fs.readFile(restarted, 'utf8'));
    assert(!result.error, result.error);
    assert(result.loggedIn && result.aboutVisible);
    assert(result.iconsLoaded, '升级后标题栏与关于窗口应加载统一的应用图标');
    assert.equal(result.info.version, '0.0.2');
    assert.equal(path.normalize(result.executable).toLowerCase(), executable.toLowerCase(), '更新必须重启原安装目录的副本');
    assert.deepEqual(await fs.readFile(path.join(home, 'data/instance.json')), instance);
    assert(await exists(startMenu)); assert.equal(await exists(desktop), false);
    await assertShortcut(startMenu, executable);
    await until(() => fetch(result.origin + '/health').then(() => false, () => true));
  });
} catch (error) {
  failed = true; console.error(error);
  const current = runtime.page;
  if (current && !current.isClosed()) {
    await fs.writeFile(path.join(directory, 'failure.json'), JSON.stringify({ mode, requests, state: await state(current).catch(() => null), error: String(error) }, null, 2));
    await current.screenshot({ path: path.join(directory, 'failure.png'), animations: 'disabled' }).catch(() => {});
  }
}
finally {
  await runtime.close().catch(() => {});
  if (await exists(executable)) await run(path.join(installDirectory, 'Uninstall ' + productName + '.exe'), ['/S', '/currentuser', '_?=' + installDirectory]).catch(error => { failed = true; console.error(error); });
  try { await fixture.verifyBoth(); await fixture.dispose(); }
  catch (error) { failed = true; console.error(error); }
  if (previousSource) await fs.writeFile(sourceFile, previousSource); else await fs.rm(sourceFile, { force: true });
  await fs.rm(bootstrap, { force: true });
  server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify({ status: failed ? 'failed' : 'passed', directory, records,
    notVerified: ['所有用户安装和真实 UAC 提权', '正式更新地址、签名和干净操作系统'], scope: '实际应用代码和 NSIS，独立应用标识、安装目录与 AppData，逐阶段核对用户资料及更新缓存标记，未发布' }, null, 2));
  console.log('更新验收记录：' + directory);
}
if (failed) process.exit(1);
