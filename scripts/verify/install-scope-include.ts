import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { root } from '../desktop/resources.js';

export async function testInclude(appId: string, productName: string, directory: string, personal: string, machine: string) {
  const assets = path.join(root, 'assets/desktop');
  const original = (await fs.readFile(path.join(assets, 'installer.nsh'), 'utf8')).replaceAll('\r\n', '\n');
  const scope = await fs.readFile(path.join(assets, 'install-scope.nsh'), 'utf8');
  const fixture = await fs.readFile(path.join(root, 'scripts/verify/install-scope-fixture.nsh'), 'utf8');
  assert(/^org\.dbforester\.(?:scope-|lab\.)/.test(appId));
  const builder = path.dirname(createRequire(import.meta.url).resolve('app-builder-lib/package.json'));
  const template = await fs.readFile(path.join(builder, 'templates/nsis/include/installer.nsh'), 'utf8');
  const registration = template.match(/!macro registryAddInstallInfo[\s\S]*?!macroend/)![0]
    .replace('registryAddInstallInfo', 'DBForesterFixtureRegistration')
    .replaceAll('SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"', 'HKCU "${DBF_INSTALL}"')
    .replaceAll('SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"', 'HKCU "${DBF_UNINSTALL}"');
  assert(!registration.includes('SHELL_CONTEXT') && !registration.includes('HKLM'));
  // Inline only in the unique test build. No test switches enter shipping scripts.
  const migration = (await fs.readFile(path.join(assets, 'install-migration.nsh'), 'utf8')).replaceAll('\r\n', '\n')
    .replace('${AndIfNot} ${isForAllUsers}', '${AndIfNot} ${isForAllUsers}\n    ${AndIf} $testAction != "migrate"')
    .replace('StrCpy $dbInitiator $0', 'StrCpy $dbInitiator $0\n    StrCmp $testFault "sid" 0 +2\n    StrCpy $dbInitiator "S-1-test"')
    .replace('StrCpy $9 $dbSnapshot', '!insertmacro DBForesterPause "before-retire"\n    StrCpy $9 $dbSnapshot')
    // Remove only the checked temporary copy. ExecWait itself must fail,
    // exercising the return-code checks and post-cleanup machine verification.
    .replace(/^(    ExecWait .+previous-user\.exe.+)$/m,
      '    StrCmp $testFault "cleanup" 0 +2\n      Delete "$PLUGINSDIR\\previous-user.exe"\n$1');
  assert(migration.includes('Delete "$PLUGINSDIR\\previous-user.exe"'));
  const integrity = (await fs.readFile(path.join(assets, 'install-integrity.nsh'), 'utf8')).replaceAll('\r\n', '\n')
    .replace('!macro customFiles_x64\n  Call DBForesterAfterExtract',
      '!macro customFiles_x64\n  !insertmacro DBForesterTestExtract\n  Call DBForesterAfterExtract\n  !insertmacro DBForesterPublishFixture')
    .replace('StrCmp $dbWalk "undo" undo', 'StrCmp $dbWalk "undo" undo\n    !insertmacro DBForesterTestWrite')
    .replace('StrCmp $dbProductMatches 1 0 failed', 'StrCmp $testFault "product" 0 +2\n    StrCpy $dbProductMatches 0\n    StrCmp $dbProductMatches 1 0 failed')
    .replace('StrCmpS $dbFileVersion', 'StrCmp $testFault "version" 0 +2\n    StrCpy $dbFileVersion "9.9.9"\n    StrCmpS $dbFileVersion');
  assert(integrity.includes('!insertmacro DBForesterPublishFixture'));
  const rules = scope
    .replace('!include "${DBFORESTER_INSTALL_ASSETS}\\install-migration.nsh"', () => migration)
    .replace('!include "${DBFORESTER_INSTALL_ASSETS}\\install-integrity.nsh"', () => integrity)
    .replace('!insertmacro DBForesterReadInstall HKLM allusers', '!insertmacro DBForesterMachineFixture')
    .replace('!macro customInstallMode', '!macro customInstallMode\n  !define MUI_PAGE_CUSTOMFUNCTION_SHOW DBForesterSelectUser')
    .replace('IfSilent reuse', 'IfSilent reuse\n    StrCmp $testAction "retry" 0 +2\n    Call DBForesterCheckPage\n    StrCmp $testAction "launch-error" failed')
    .replace('MessageBox MB_ICONSTOP|MB_OK "$(DBForesterStartFailed)"', 'Call DBForesterTestLaunchFailed');
  const header = { TEST_NATIVE: appId.includes('.lab.') ? 'resources\\check.node' :
    'resources\\app.asar.unpacked\\node_modules\\better-sqlite3\\prebuilds\\win32-x64.node', FIXTURE_ID: appId, FIXTURE_PRODUCT: productName, FIXTURE_DIR: directory, FIXTURE_USER: personal, FIXTURE_MACHINE: machine };
  const definitions = Object.entries(header).map(([k, v]) => '!define ' + k + ' "' + v + '"');
  // Replace the production call before inlining the fixture, which calls the same resolver.
  const init = /^  Call DBForesterResolveMode$/gm;
  assert.equal(original.match(init)?.length, 1);
  const contents = original.replace(init, '  Call DBForesterFixtureInit')
    .replace('!include "${__FILEDIR__}\\install-scope.nsh"', () => fixture + '\n' + registration + '\n' + rules)
    .replaceAll('${__FILEDIR__}', () => assets)
    .replace('!insertmacro DBForesterScope', '!insertmacro DBForesterScope\n    !insertmacro DBForesterFixture');
  assert(contents.includes('Call DBForesterFixtureInit'));
  assert(contents.includes('Call DBForesterTestLaunchFailed'));
  assert(contents.includes('!insertmacro DBForesterMachineFixture'));
  const include = path.join(directory, 'scope-fixture.nsh');
  await fs.writeFile(include, [...definitions, contents].join('\n'));
  return include;
}
