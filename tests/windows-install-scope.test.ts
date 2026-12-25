import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

// Our NSIS hook narrows the two registry passes in the assisted installer.
// Fail on a template change rather than shipping an unchecked HKCU uninstall.
const builder = path.dirname(createRequire(import.meta.url).resolve('app-builder-lib/package.json'));
const template = (name: string) => readFileSync(path.join(builder, 'templates/nsis', name), 'utf8').replaceAll('\r\n', '\n');
function inOrder(source: string, fragments: string[]) {
  let offset = 0;
  for (const fragment of fragments) {
    const next = source.indexOf(fragment, offset);
    assert(next >= 0, '请检查 electron-builder NSIS 模板中的 ' + fragment);
    offset = next + fragment.length;
  }
}

test('安装范围页在提权取消时中止后续步骤，获准时再进入所选范围', () => {
  inOrder(template('multiUserUi.nsh'), [
    '!insertmacro customInstallMode',
    'Function "${UNINSTALLER_FUNCPREFIX}${LEAVE}"',
    '!insertmacro UAC_RunElevated',
    '${Case} 1223',
    'ShowWindow $HWNDPARENT ${SW_SHOW}',
    'Abort',
    '!insertmacro setInstallModePerAllUsers',
    '!insertmacro setInstallModePerUser',
    '!insertmacro MUI_PAGE_FUNCTION_CUSTOM LEAVE',
  ]);
  inOrder(template('installer.nsi'), [
    '!insertmacro customInit', 'Section "install"', '!insertmacro UAC_RunElevated',
    '${Case} 1223', 'Quit', '!include "installSection.nsh"',
  ]);
});

test('覆盖安装先处理目标范围，随后才允许选择性迁移当前用户安装', () => {
  const utility = template('include/installUtil.nsh');
  inOrder(utility, [
    '!macro readReg ', '!insertmacro customUnInstallCheck\n', '!insertmacro customUnInstallCheckCurrentUser',
    'Function uninstallOldVersion', '!insertmacro readReg $uninstallString "$rootKey"',
    '!insertmacro readReg $installationDir "$rootKey"', 'ExecWait',
  ]);
  const reads = Array.from(utility.matchAll(/!insertmacro readReg .+? (\w+)\s*$/gm), match => match[1]);
  assert.deepEqual(reads, ['UninstallString', 'UninstallString', 'InstallLocation', 'KeepShortcuts']);
  inOrder(template('installSection.nsh'), [
    '!insertmacro uninstallOldVersion SHELL_CONTEXT', '!insertmacro handleUninstallResult SHELL_CONTEXT',
    '!insertmacro uninstallOldVersion HKEY_CURRENT_USER', '!insertmacro handleUninstallResult HKEY_CURRENT_USER',
    '!insertmacro installApplicationFiles',
  ]);
});

const asset = (name: string) => readFileSync(path.resolve('assets/desktop', name + '.nsh'), 'utf8').replaceAll('\r\n', '\n');

test('26.18.0 的解压回调先恢复目标，注册与快捷方式完成后才能移除个人版', () => {
  const metadata = JSON.parse(readFileSync(path.join(builder, 'package.json'), 'utf8'));
  assert.equal(metadata.version, '26.18.0');
  inOrder(template('installSection.nsh'), [
    '!insertmacro handleUninstallResult HKEY_CURRENT_USER', 'SetOutPath $INSTDIR',
    '!insertmacro installApplicationFiles', '!insertmacro registryAddInstallInfo',
    '!insertmacro addStartMenuLink', '!insertmacro addDesktopLink', '!insertmacro customInstall',
  ]);
  inOrder(template('include/installer.nsh'), [
    '!insertmacro extractEmbeddedAppPackage', 'File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"',
    '!macro registryAddInstallInfo', 'InstallLocation "$INSTDIR"', 'StrCpy $0 "/allusers"', 'QuietUninstallString',
  ]);
  inOrder(template('include/extractAppPackage.nsh'), [
    '!insertmacro decompress', '!insertmacro custom_files_post_decompression', '!insertmacro customFiles_arm64',
    '!insertmacro customFiles_x64', '!insertmacro customFiles_ia32',
  ]);
  const transition = asset('install-transition');
  assert.doesNotMatch(transition, /^\s*(?:ExecWait|Call DBForesterRemovePersonal)/m);
  inOrder(transition, ['!macro customUnInstallCheckCurrentUser', 'Call DBForesterPrepareMachine', '!macroend']);
  inOrder(asset('installer'), [
    '!macro customInstall\n', 'Call DBForesterVerifyMachine', 'CreateShortCut', 'Call DBForesterFinishMigration',
  ]);
  inOrder(asset('install-migration'), [
    'Function DBForesterFinishMigration', 'StrCmp $dbVerified 1', 'Call DBForesterReadPhase',
    'StrCpy $dbPhase "cleanup"', 'Call DBForesterSavePhase', 'Call DBForesterValidateTarget', 'StrCmp $dbTargetSafe 1 0 warn',
    'UAC_AsUser_Call Function DBForesterRemovePersonal', 'Call DBForesterRemovePersonal', 'Call DBForesterVerifyMachine',
    'StrCpy $dbPhase "done"',
  ]);
});

test('故障注入仅在测试包中，正式脚本不递归移除目录或执行迁移记录中的路径', () => {
  const migration = asset('install-migration');
  const scripts = readdirSync(path.resolve('assets/desktop')).filter(file => file.endsWith('.nsh'))
    .map(file => asset(file.slice(0, -4))).join('\n');
  assert.doesNotMatch(scripts, /FIXTURE_|testFault|testAction|scenario\.ini|RMDir\s+\/r|\/REBOOTOK/i);
  assert.equal(scripts.match(/!macro preInit\b/g)?.length, 1);
  assert.equal(scripts.match(/!macro customUnInit\b/g)?.length, 1);
  inOrder(asset('installer-guard'), ['!macro preInit', '!insertmacro DBForesterRejectDeleteSwitch',
    '!macro customUnInit', '!insertmacro DBForesterRejectDeleteSwitch']);
  inOrder(asset('installer'), ['!macro customInit', 'Call DBForesterCheckInstallDir',
    'DBForesterPriorLocation HKCU', 'DBForesterPriorLocation HKLM', 'Call DBForesterResolveMode', 'Call DBForesterLoadShortcutChoices']);
  assert.equal(migration.match(/\bExecWait\b/g)?.length, 1);
  inOrder(migration, ['Function DBForesterRemovePersonal', 'Call DBForesterSource', 'StrCmp $6 $9',
    'CopyFiles /SILENT', 'StrCmp $0 $4', 'ExecWait', '/S /currentuser /KEEP_APP_DATA --updated _?=$7',
    'IfFileExists', 'ReadRegStr $0 HKCU']);
});
