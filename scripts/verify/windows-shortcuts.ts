import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');

async function query(script: string, file?: string) {
  const setup = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', setup + script], {
    windowsHide: true, timeout: 15000,
    env: file ? { ...process.env, DBFORESTER_TEST_SHORTCUT: file } : process.env,
  });
  return JSON.parse(stdout);
}

export async function shortcutPaths(name: string) {
  const folders = await query(`
    @{
      desktop = [Environment]::GetFolderPath('DesktopDirectory')
      startMenu = [Environment]::GetFolderPath('Programs')
    } | ConvertTo-Json -Compress
  `);
  assert(folders.desktop && folders.startMenu, '无法定位当前用户的桌面或开始菜单');
  return { desktop: path.join(folders.desktop, name + '.lnk'), startMenu: path.join(folders.startMenu, name + '.lnk') };
}

export async function assertShortcut(file: string, executable: string) {
  // WScript.Shell may lose characters outside the Windows ANSI code page, even with UTF-8 stdout.
  const link = await query(`
    $file = $env:DBFORESTER_TEST_SHORTCUT
    $folder = (New-Object -ComObject Shell.Application).NameSpace([IO.Path]::GetDirectoryName($file))
    $item = $folder.ParseName([IO.Path]::GetFileName($file))
    if (!$item -or !$item.IsLink) { throw "Missing or invalid shortcut: $file" }
    $link = $item.GetLink
    [string]$icon = ''
    $index = $link.GetIconLocation([ref]$icon)
    @{ target = $link.Path; icon = $icon; index = $index } | ConvertTo-Json -Compress
  `, file);
  // Windows Shell expands 8.3 aliases that may still appear in the runner's TEMP path.
  const expected = await realpath(executable);
  assert.equal(await realpath(link.target), expected, '快捷方式目标不符：' + file);
  assert.equal(await realpath(link.icon), expected, '快捷方式图标路径不符：' + file);
  assert.equal(link.index, 0, '快捷方式图标序号不符：' + file);
}
