import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Arch, Platform } from 'electron-builder';
import { root } from '../desktop/resources.js';
import { windowsAppIcon, windowsInstallerOptions } from '../desktop/windows-installer.js';
import { buildDesktop } from '../desktop/windows-manifest.js';
import { installerDataFixture } from './installer-data.js';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('卸载验收需要 Windows x64。');
const fixture = await installerDataFixture('uninstall');
const { id, productName, packageName, cache, profile } = fixture;
const appId = 'org.dbforester.uninstall-check.' + id;
const directory = path.join(root, 'artifacts/desktop', id);
const install = path.join(directory, '独立 安装', productName);
const project = path.join(directory, 'fixture');
const executable = productName + '.exe';
const uninstaller = path.join(install, 'Uninstall ' + executable);
const finished = path.join(directory, 'finished');
const cancelled = path.join(directory, 'cancelled');
const locked = path.join(profile, 'busy.db');
const records: { choice: string; profile: boolean; cache: boolean; feedback: string }[] = [];
const exists = async (file: string) => fs.access(file).then(() => true, () => false);

async function run(file: string, args: string[], expected = 0) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { windowsVerbatimArguments: true, stdio: 'inherit' });
    const timer = setTimeout(() => { child.kill(); reject(new Error('卸载验收超时')); }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === expected) resolve();
      else reject(new Error(path.basename(file) + ' 退出码 ' + code + '，预期 ' + expected));
    });
  });
}

// Instrument a disposable copy only. The real NSIS pages, leave callback,
// installation section, data cleanup and completion text run unmodified.
async function testInclude() {
  const assets = path.join(root, 'assets/desktop');
  const original = await fs.readFile(path.join(assets, 'installer.nsh'), 'utf8');
  const page = await fs.readFile(path.join(assets, 'uninstall-options.nsh'), 'utf8');
  // Simulate an unavailable shell without changing accounts or requesting UAC.
  const lookup = "System::Call 'user32::GetShellWindow() p.r0'";
  const data = (await fs.readFile(path.join(assets, 'uninstall-data.nsh'), 'utf8'))
    .replace(lookup, () => lookup + '\n    StrCmp $fixtureChoice "11-unverified" 0 +2\n      StrCpy $0 0');
  const test = await fs.readFile(path.join(root, 'scripts/verify/uninstall-fixture.nsh'), 'utf8');
  const options = page.replace('SHOW un.DBForesterShowOptions', 'SHOW un.FixtureShow')
    .replace('PRE un.DBForesterFinish', 'PRE un.DBForesterFinish\n  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.FixtureFinish');
  const contents = original.replace('!include "${__FILEDIR__}\\uninstall-options.nsh"', () => options)
    .replace('!include "${__FILEDIR__}\\uninstall-data.nsh"', () => data)
    .replaceAll('${__FILEDIR__}', () => assets)
    .replace('!insertmacro DBForesterOptions', () => '!insertmacro DBForesterOptions\n' + test);
  assert(contents.includes('11-unverified'));
  assert(contents.includes('SHOW un.FixtureShow') && contents.includes('Function un.FixtureFinish'));
  const defines = {
    FIXTURE_ID: appId, FIXTURE_NAME: packageName, FIXTURE_PRODUCT: productName,
    FIXTURE_ROOT: directory, FIXTURE_DIR: install, FIXTURE_FILE: locked,
  };
  const header = Object.entries(defines).map(([key, value]) => '!define ' + key + ' "' + value + '"');
  const include = path.join(directory, 'fixture.nsh');
  await fs.writeFile(include, [...header, contents].join('\n'));
  return include;
}

async function buildFixture() {
  await fs.mkdir(project, { recursive: true });
  // A real Electron payload exercises the same PE and archive checks as the installer.
  await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({
    name: packageName, version: '0.0.1', description: '卸载选项验收', author: 'DBForester contributors', main: 'main.cjs',
  }));
  await fs.writeFile(path.join(project, 'main.cjs'), "require('electron').app.quit();\n");
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  for (const name of ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD']) delete process.env[name];
  const files = await buildDesktop({
    projectDir: project, publish: 'never', targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    config: {
      appId, productName, executableName: productName, asar: true,
      electronVersion: JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).devDependencies.electron,
      electronDist: path.join(root, 'node_modules/electron/dist'), npmRebuild: false, nodeGypRebuild: false,
      files: ['main.cjs', 'package.json'],
      directories: { output: path.join(directory, 'package') }, icon: windowsAppIcon,
      win: { target: ['nsis'] }, publish: null,
      nsis: { ...windowsInstallerOptions(), include: await testInclude(), shortcutName: productName, artifactName: 'Uninstall-Check.exe' },
    },
  });
  const setup = files.find(file => file.endsWith('Uninstall-Check.exe'));
  assert(setup);
  return setup;
}

async function check(setup: string, choice: string, keepProfile: boolean, keepCache: boolean, flags = ['/currentuser']) {
  for (const folder of [profile, cache]) {
    if (!await exists(folder)) await fixture.reserve(folder);
  }
  if (!await exists(uninstaller)) await run(setup, ['/S', '/currentuser', '/D=' + install]);
  await fixture.verifyBoth();
  await fs.writeFile(locked, 'SQLite sample');
  if (choice === '11-program') await fs.writeFile(path.join(install, 'in-use.bin'), 'program sample');
  await fs.writeFile(path.join(directory, 'choice'), choice);
  for (const file of [finished, cancelled]) await fs.rm(file, { force: true });
  const cancel = choice === '11-cancel' || choice === 'blocked';
  const copy = path.join(directory, 'temporary-uninstaller.exe');
  await fs.copyFile(uninstaller, copy);
  await run(copy, [...flags, '_?=' + install], cancel ? 1 : 0);
  const feedback = cancel ? await fs.readFile(cancelled, 'utf8') : await fs.readFile(finished, 'utf16le');
  if (cancel) assert.equal(feedback, choice);
  assert.equal(await exists(path.join(install, executable)), cancel);
  assert.equal(await exists(profile), keepProfile);
  assert.equal(await exists(cache), keepCache);
  if (keepProfile) await fixture.verify(profile);
  if (keepCache) await fixture.verify(cache);
  if (!keepProfile) assert.match(feedback, /本地用户资料已清除|Local user data cleared/);
  if (!keepCache) assert.match(feedback, /软件更新缓存已清除|Update cache cleared/);
  if (choice === '10-locked' || choice === '11-junction') {
    assert.match(feedback, /本地用户资料未能完全清除|Local user data could not/);
  }
  if (choice === '11-unverified') assert.match(feedback, /无法确认发起卸载|Could not verify the Windows user/);
  if (choice === '11-program') {
    assert.match(feedback, /软件更新缓存未能完全清除|update cache could not/);
    await fs.unlink(path.join(install, 'in-use.bin'));
  }
  records.push({ choice: [choice, ...flags].join(' '), profile: keepProfile, cache: keepCache, feedback });
  console.log('PASS', choice, flags.join(' '));
}

let failed = false;
try {
  const setup = await buildFixture();
  await check(setup, '11-cancel', true, true);
  for (const flag of ['--updated', '/KEEP_APP_DATA', '--unknown']) await check(setup, 'blocked', true, true, ['/currentuser', flag]);
  await check(setup, '00', true, true);
  await check(setup, '01', true, false, []);
  await check(setup, '10-locked', true, true);
  await check(setup, '11-unverified', true, true);
  await check(setup, '11-program', true, true);
  const outside = path.join(directory, 'external');
  const link = path.join(profile, 'linked');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'export'), id);
  await fs.symlink(outside, link, 'junction');
  try {
    await check(setup, '11-junction', true, false);
    assert.equal(await fs.readFile(path.join(outside, 'export'), 'utf8'), id);
  } finally {
    assert((await fs.lstat(link)).isSymbolicLink());
    assert.equal(await fs.realpath(link), await fs.realpath(outside));
    await fs.unlink(link);
  }
  await check(setup, '10', false, true);
  await check(setup, '11', false, false);
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  if (await exists(uninstaller)) await run(uninstaller, ['/S', '/currentuser', '_?=' + install])
    .catch(error => { failed = true; console.error(error); });
  await fixture.dispose().catch(error => { failed = true; console.error(error); });
  await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify({ status: failed ? 'failed' : 'passed', records }, null, 2));
  console.log('隔离卸载验收记录 ' + directory);
}
if (failed) process.exit(1);
