import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { assertShortcut } from '../scripts/verify/windows-shortcuts.js';

test('Windows 安装与更新验收保留跨字符集的快捷方式名、目标和图标', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbf-shortcut-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }));

  // Mixed scripts exercise paths that neither Windows-1252 nor GBK can encode.
  const target = path.join(dir, "中文 空格 [אבגד] '目标'.txt");
  const other = path.join(dir, 'other.txt');
  await fs.writeFile(target, 'test');
  await fs.writeFile(other, 'other');
  const links = [
    { name: "安装验收 [אבגד] '入口'.lnk", icon: target, index: 0 },
    { name: 'wrong-icon.lnk', icon: other, index: 0 },
    { name: 'wrong-index.lnk', icon: target, index: 3 },
  ];
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $folder = (New-Object -ComObject Shell.Application).NameSpace($env:DBFORESTER_TEST_DIR)
    foreach ($spec in ($env:DBFORESTER_TEST_LINKS | ConvertFrom-Json)) {
      [IO.File]::WriteAllBytes([IO.Path]::Combine($env:DBFORESTER_TEST_DIR, $spec.name), [byte[]]@())
      $link = $folder.ParseName($spec.name).GetLink
      $link.Path = $env:DBFORESTER_TEST_TARGET
      $link.SetIconLocation($spec.icon, $spec.index)
      $link.Save()
    }
    (New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:DBFORESTER_TEST_DIR).ShortPath
  `], {
    windowsHide: true, timeout: 15000,
    env: { ...process.env, DBFORESTER_TEST_DIR: dir, DBFORESTER_TEST_TARGET: target, DBFORESTER_TEST_LINKS: JSON.stringify(links) },
  });

  const [valid, wrongIcon, wrongIndex] = links.map(link => path.join(dir, link.name));
  await assertShortcut(valid, target);
  const shortDir = stdout.trim();
  if (shortDir && shortDir !== dir) {
    await assertShortcut(valid, path.join(shortDir, path.basename(target)));
  }
  await assert.rejects(assertShortcut(valid, other), /目标不符/);
  await assert.rejects(assertShortcut(wrongIcon, target), /图标路径不符/);
  await assert.rejects(assertShortcut(wrongIndex, target), /图标序号不符/);
});
