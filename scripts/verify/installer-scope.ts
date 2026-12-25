import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Arch, Platform } from 'electron-builder';
import { verifyMigration } from './installer-migration.js';
import { testInclude } from './install-scope-include.js';
import { root, resource } from '../desktop/resources.js';
import { windowsAppIcon, windowsInstallerOptions } from '../desktop/windows-installer.js';
import { buildDesktop } from '../desktop/windows-manifest.js';
import { DesktopRuntime } from './desktop-runtime.js';
import { until } from './harness.js';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('安装范围验收需要 Windows x64。');
const id = 'scope-' + randomBytes(6).toString('hex');
const directory = path.join(root, 'artifacts/desktop', id);
const personal = path.join(directory, '个人 安装');
const out = path.join(directory, 'package');
const machine = path.join(out, 'win-unpacked');
const appId = 'org.dbforester.' + id;
const productName = 'DBForester ' + id;
const profile = path.join(process.env.APPDATA!, productName);
const cache = path.join(process.env.LOCALAPPDATA!, 'dbforester-' + id + '-updater');
const launchLog = path.join(directory, 'launches.jsonl');
const decisions = path.join(directory, 'decision');
const exe = productName + '.exe';
const uninstaller = 'Uninstall ' + exe;
const actual = new DesktopRuntime(profile, path.join(machine, exe));
const records: string[] = [];
const exists = async (file: string) => fs.access(file).then(() => true, () => false);
const config = path.join(directory, 'scenario.ini');
await fs.mkdir(path.dirname(directory), { recursive: true });
await fs.mkdir(directory);
const marker = path.join(profile, 'unchanged');
const cacheMarker = path.join(cache, 'unchanged');
const reserved: string[] = [];

async function releaseFixture(folder: string) {
  assert([profile, cache].includes(folder));
  assert.equal((await fs.lstat(folder)).isSymbolicLink(), false);
  assert.equal(await fs.realpath(folder), path.join(await fs.realpath(path.dirname(folder)), path.basename(folder)));
  assert.equal(await fs.readFile(path.join(folder, 'unchanged'), 'utf8'), id);
  await fs.rm(folder, { recursive: true, maxRetries: 3 });
}

async function buildFixture() {
  const bootstrap = path.join(directory, 'scope.cjs');
  // A normal secondary launch executes real desktop/main and its single-instance
  // handler. A short-lived recording launch also checks which binary was used.
  await fs.writeFile(bootstrap, `const fs = require('node:fs');
const { app } = require('electron');
process.env.DBFORESTER_DESKTOP_HOME = ${JSON.stringify(profile)};
fs.appendFileSync(${JSON.stringify(launchLog)}, JSON.stringify(process.execPath)+'\\n');
if(fs.existsSync(${JSON.stringify(path.join(directory, 'record-only'))})) app.quit();
else void import('../../../dist/desktop/desktop/main.js');`);
  const main = path.relative(root, bootstrap).replaceAll('\\', '/');
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  for (const name of ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD']) delete process.env[name];
  const files = await buildDesktop({
    projectDir: root, publish: 'never', targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    config: {
      appId, productName, executableName: productName, extraMetadata: { name: 'dbforester-' + id, version: '0.0.1', main },
      directories: { output: out }, icon: windowsAppIcon,
      electronVersion: JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).devDependencies.electron,
      electronDist: path.join(root, 'node_modules/electron/dist'), npmRebuild: false, nodeGypRebuild: false,
      extraResources: [{ from: resource('win32-x64').tools, to: 'database-tools', filter: ['bin/mongoimport.exe', 'source.json'] }],
      compression: 'store', asar: true, asarUnpack: ['**/*.node'],
      files: [main, 'dist/desktop/**/*', 'dist/server/**/*', 'dist/web/**/*', 'package.json', '!dist/desktop/update-check.*',
        '!**/*.map', '!node_modules/{antd,@ant-design,@monaco-editor,monaco-editor,react,react-dom}/**/*'],
      win: { target: ['nsis'] }, publish: null,
      nsis: { ...windowsInstallerOptions(), include: await testInclude(appId, productName, directory, personal, machine), shortcutName: productName, artifactName: 'Scope-Check.exe' },
    },
  });
  const setup = files.find(file => file.endsWith('Scope-Check.exe'));
  assert(setup);
  return setup;
}

async function run(file: string, args: string[], expected = 0) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { windowsVerbatimArguments: true, stdio: 'inherit' });
    const timer = setTimeout(() => { child.kill(); reject(new Error('安装范围测试超时 ' + args.join(' '))); }, 210000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === expected) resolve();
      else reject(new Error(path.basename(file) + ' 退出码 ' + code + '，预期 ' + expected));
    });
  });
}

async function check(name: string, action: () => Promise<void>) {
  await action();
  assert.equal(await fs.readFile(marker, 'utf8'), id);
  assert.equal(await fs.readFile(cacheMarker, 'utf8'), id);
  records.push(name);
  console.log('PASS', name);
}

async function scenario(action: string, machinePresent: boolean) {
  await fs.writeFile(config, '[test]\r\naction=' + action + '\r\nmachine=' + (machinePresent ? 'yes' : 'no') + '\r\n');
}

async function result() {
  const lines = (await fs.readFile(decisions, 'utf16le')).split('\n');
  await fs.unlink(decisions);
  return lines;
}
const personalApp = path.join(personal, exe);
const machineApp = path.join(machine, exe);
const remove = () => run(path.join(personal, uninstaller), ['/S', '/currentuser', '_?=' + personal]);
let failed = false;

try {
  for (const folder of [profile, cache]) {
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'unchanged'), id, { flag: 'wx' });
    reserved.push(folder);
  }
  const setup = await buildFixture();
  const user = ['/S', '/currentuser', '/D=' + personal];
  await check('首次运行未指定目录时可核对安装范围，不创建默认安装', async () => {
    await scenario('machine', false);
    await run(setup, ['/S', '/currentuser']);
    assert.deepEqual(await result(), ['all', machine, '', '']);
    assert.equal(await exists(personalApp), false);
  });
  await check('模拟全新全机安装，资料和更新缓存路径不可用作安装目录', async () => {
    await scenario('machine', false);
    await run(setup, user);
    assert.deepEqual(await result(), ['all', machine, '', '']);
    await scenario('plan-update', false);
    for (const destination of [profile, cache]) {
      await run(setup, ['/S', '/currentuser', '/D=' + destination], 87);
      assert.equal(await exists(decisions), false);
    }
  });
  await scenario('user', false);
  await check('首次个人安装和同范围覆盖', async () => {
    await run(setup, user);
    await fs.access(personalApp);
    await fs.copyFile(path.join(personal, uninstaller), path.join(machine, uninstaller));
    await scenario('plan-update', false);
    await run(setup, ['/S', '--updated']);
    assert.deepEqual(await result(), ['CurrentUser', personal, personal, '']);
    await scenario('user', false);
    await run(setup, user);
    await fs.access(personalApp);
  });
  await check('模拟双安装时更新个人版或全机版，另一份保持原样', async () => {
    await scenario('plan-update', true);
    await run(setup, ['/S', '--updated', '/D=' + personal]);
    assert.deepEqual(await result(), ['CurrentUser', personal, personal, '']);
    await run(setup, ['/S', '--updated', '/D=' + machine]);
    assert.deepEqual(await result(), ['all', machine, machine, '']);
    await run(setup, ['/S', '--updated'], 87);
    await run(setup, ['/S', '--updated', '/currentuser', '/D=' + machine], 87);
    await run(setup, ['/S', '--updated', '/allusers', '/D=' + personal], 87);
    await run(setup, ['/S', '--updated', '--delete-app-data', '/D=' + personal], 87);
    assert.equal(await exists(decisions), false);
    await scenario('machine', true);
    await run(setup, user);
    assert.deepEqual(await result(), ['all', machine, machine, '']);
    await fs.access(personalApp);
    await scenario('user', true);
    await run(setup, ['/S', '--updated', '/D=' + personal]);
    await fs.access(personalApp);
    await fs.access(machineApp);
  });
  await check('切换范围时拒绝无效目标和目录联接，原个人版仍可用', async () => {
    await scenario('blocked', false);
    await fs.writeFile(path.join(directory, 'blocked'), id, { flag: 'wx' });
    await run(setup, user, 87);
    await fs.access(personalApp);
    await scenario('migrate', false);
    const link = path.join(personal, 'external-directory');
    await fs.symlink(path.dirname(marker), link, 'junction');
    try {
      await run(setup, user, 87);
      assert.equal(await exists(decisions), false);
      await fs.access(personalApp);
    } finally {
      assert((await fs.lstat(link)).isSymbolicLink());
      await fs.unlink(link);
    }
  });
  await remove();
  await check('已有全机版时个人静默安装不启动、不创建副本', async () => {
    await scenario('plan-update', true);
    await run(setup, ['/S', '--updated']);
    assert.deepEqual(await result(), ['all', machine, machine, '']);
    await scenario('reuse', true);
    await run(setup, user);
    assert.equal(await exists(personalApp), false);
    assert.equal(await exists(launchLog), false);
  });
  await check('模拟启动失败后仍停留在安装范围选择页', async () => {
    await scenario('launch-error', true);
    await run(setup, [], 2);
    assert.equal(await exists(personalApp), false);
    assert.equal(await exists(launchLog), false);
  });
  await check('在安装范围页选择个人版时唤起已有全机程序，不产生第二份安装', async () => {
    const onlyRecord = path.join(directory, 'record-only');
    await fs.writeFile(onlyRecord, id);
    await scenario('choose', true);
    await run(setup, []);
    await until(() => exists(launchLog));
    assert.equal(JSON.parse((await fs.readFile(launchLog, 'utf8')).trim()), machineApp);
    await fs.unlink(onlyRecord);
    assert.equal(await exists(personalApp), false);
  });
  await check('单实例响应第二次启动，从托盘恢复已有工作区', async () => {
    const page = await actual.start();
    await page.getByRole('heading', { name: '创建管理员', exact: true }).waitFor();
    await actual.preferTray();
    const application = actual.application!;
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    const visible = () => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    assert.equal(await visible(), false);
    await scenario('reuse', true);
    await run(setup, ['/currentuser']);
    await until(visible);
    assert.equal(await exists(personalApp), false);
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    await page.screenshot({ path: path.join(directory, 'restored.png') });
    await actual.close();
  });
  await check('全机记录缺失程序文件或产品不匹配时允许修复安装', async () => {
    const saved = machineApp + '.saved';
    await fs.rename(machineApp, saved);
    try {
      await scenario('user', true);
      await run(setup, user);
      await fs.access(personalApp);
      await remove();
      await fs.copyFile(process.execPath, machineApp);
      await run(setup, user);
      await fs.access(personalApp);
      await remove();
    } finally {
      await fs.rename(saved, machineApp);
    }
  });
  await scenario('user', false);
  await run(setup, user);
  process.env.MONGO_TOOLS_DIR ??= path.join(resource('win32-x64').tools, 'bin');
  await verifyMigration({ directory, personal, exe, setup, profile, cache, user, run, check });
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await actual.close().catch(error => { failed = true; console.error(error); });
  if (await exists(path.join(personal, uninstaller))) await remove().catch(error => { failed = true; console.error(error); });
  for (const folder of reserved) await releaseFixture(folder).catch(error => { failed = true; console.error(error); });
  await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify({
    status: failed ? 'failed' : 'passed', records,
    scope: '真实当前用户安装、卸载、应用启动和托盘恢复。以隔离 HKCU 项模拟全机注册信息及提权后的范围决定。',
    notVerified: ['真实 HKLM 安装、提权同意或拒绝、跨账号、干净系统及已签名发行包'],
  }, null, 2));
  console.log('安装范围验收记录 ' + directory);
}
if (failed) process.exit(1);
