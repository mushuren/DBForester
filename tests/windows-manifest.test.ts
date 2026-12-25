import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { payloadFiles, requirePayload } from '../scripts/desktop/windows-manifest.js';
import { toolNames } from '../scripts/desktop/resources.js';

test('安装清单绑定文件相对路径、长度和原始字节，拒绝 NSIS 变量插值', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbf-payload-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, '中文 路径'));
  const file = path.join(dir, '中文 路径', 'binary.node');
  await fs.writeFile(file, Buffer.from([0, 255, 128]));
  const [first] = await payloadFiles(dir);
  assert.deepEqual(first, {
    relative: '中文 路径\\binary.node', bytes: 3,
    sha512: createHash('sha512').update(Buffer.from([0, 255, 128])).digest('hex'),
  });
  await fs.writeFile(file, Buffer.from([0, 255, 127]));
  assert.notEqual((await payloadFiles(dir))[0].sha512, first.sha512);
  await fs.writeFile(path.join(dir, '$INSTDIR'), '');
  await assert.rejects(payloadFiles(dir), /文件名/);
});

test('正式 Windows 包必须包含对应架构的 SQLite、Electron 资源及全部数据库工具', () => {
  const files = ['App.exe', 'resources\\app.asar', 'icudtl.dat', 'resources.pak', 'ffmpeg.dll', 'v8_context_snapshot.bin',
    'resources\\elevate.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'vulkan-1.dll', 'vk_swiftshader.dll', 'snapshot_blob.bin',
    'resources\\app.asar.unpacked\\node_modules\\better-sqlite3\\prebuilds\\win32-x64.node',
    ...toolNames.map(name => 'resources\\database-tools\\bin\\' + name + '.exe'),
  ].map(relative => ({ relative, bytes: 1, sha512: 'a'.repeat(128) }));
  requirePayload(files, 'App', 'x64', true);
  assert.throws(() => requirePayload(files, 'App', 'arm64', true), /arm64/);
  for (const missing of files) {
    assert.throws(() => requirePayload(files.filter(f => f !== missing), 'App', 'x64', true), /必要资源/);
  }
});
