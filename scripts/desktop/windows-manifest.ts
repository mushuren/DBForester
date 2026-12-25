import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build, type Configuration } from 'electron-builder';
import { desktopAppId } from '../../src/shared/brand.js';
import { toolNames } from './resources.js';

type BuildOptions = Omit<NonNullable<Parameters<typeof build>[0]>, 'config'> & { config: Configuration };
type Resource = { relative: string; bytes: number; sha512: string };

export async function payloadFiles(root: string): Promise<Resource[]> {
  const files: Resource[] = [];
  async function visit(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const relative = path.relative(root, file).split(path.sep).join('\\');
      // Paths below become quoted literals in a generated NSIS include.
      assert(!/["$\\/:*?<>|\x00-\x1f]|[. ]$/.test(entry.name), '无法安全嵌入文件名 ' + relative);
      if (entry.isDirectory()) { await visit(file); continue; }
      assert(entry.isFile(), '安装清单禁止链接或特殊文件 ' + relative);
      const { size } = await fs.stat(file);
      assert(size < 0x80000000, '文件超过安装校验支持的大小 ' + relative);
      const digest = createHash('sha512');
      for await (const chunk of createReadStream(file)) digest.update(chunk);
      files.push({ relative, bytes: size, sha512: digest.digest('hex') });
    }
  }
  await visit(root);
  return files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0);
}

export function requirePayload(files: Resource[], name: string, architecture: string, application: boolean) {
  const required = [name + '.exe', 'resources\\app.asar', 'icudtl.dat', 'resources.pak', 'ffmpeg.dll', 'v8_context_snapshot.bin',
    'resources\\elevate.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'vulkan-1.dll', 'vk_swiftshader.dll', 'snapshot_blob.bin'];
  if (application) {
    required.push('resources\\app.asar.unpacked\\node_modules\\better-sqlite3\\prebuilds\\win32-' + architecture + '.node',
      ...toolNames.map(tool => 'resources\\database-tools\\bin\\' + tool + '.exe'));
  }
  for (const relative of required) {
    assert(files.some(file => file.relative === relative && file.bytes > 0), 'Windows 安装包缺少必要资源 ' + relative);
  }
}

// Windows can encode a prerelease as a numeric ProductVersion and a distinct
// FileVersion string. Preserve the actual PE values independently of DisplayVersion.
export async function executableVersions(file: string, name: string, version: string) {
  const shell = path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Item -LiteralPath $env:DBF_EXE).VersionInfo | Select-Object ProductName,ProductVersion,FileVersion | ConvertTo-Json -Compress';
  const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', command],
    { env: { ...process.env, DBF_EXE: file }, windowsHide: true });
  const info = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''));
  assert.equal(info.ProductName, name);
  const base = version.split(/[-+]/)[0];
  for (const value of [info.ProductVersion, info.FileVersion]) {
    assert(typeof value === 'string' && /^[a-zA-Z0-9.+_-]+$/.test(value));
    assert.equal(value.split(/[-+]/)[0].split('.').slice(0, 3).join('.'), base, '主程序和安装包版本不匹配');
  }
  return info;
}

// In 26.18.0 the signed elevate.exe is injected into the archive before
// win-unpacked is finalized. Inspect exactly the archive embedded by NSIS.
export async function buildDesktop(options: BuildOptions) {
  if (process.platform !== 'win32') return build(options);
  const { getPath7za } = await import('app-builder-lib/out/toolsets/7zip.js');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dbforester-manifest-'));
  const directory = path.join(temporary, 'payload');
  try {
    return await build({
      ...options,
      async effectiveOptionComputed(input: unknown) {
        if (await options.effectiveOptionComputed?.(input)) return true;
        if (!Array.isArray(input) || !input[0]?.APP_GUID) return false;
        const [defines] = input;
        const archives = [defines.APP_64, defines.APP_ARM64, defines.APP_32].filter(Boolean);
        assert.equal(archives.length, 1);
        await promisify(execFile)(await getPath7za(), ['x', '-y', '-bso0', '-o' + directory, archives[0]], { windowsHide: true });
        const architecture = defines.APP_64 ? 'x64' : defines.APP_ARM64 ? 'arm64' : 'ia32';
        const files = await payloadFiles(directory);
        requirePayload(files, defines.PRODUCT_FILENAME, architecture, defines.APP_ID === desktopAppId);
        const pe = await executableVersions(path.join(directory, defines.PRODUCT_FILENAME + '.exe'), defines.PRODUCT_NAME, defines.VERSION);
        const manifest = path.join(temporary, 'payload.nsh');
        const lines = [
          '!define DBF_PRODUCT_VERSION "' + pe.ProductVersion + '"',
          '!define DBF_FILE_VERSION "' + pe.FileVersion + '"',
          '!macro DBForesterPayload',
          ...files.map(f => '  !insertmacro DBForesterEntry "' + f.relative + '" ' + f.bytes + ' "' + f.sha512 + '"'),
          '!macroend', '',
        ];
        await fs.writeFile(manifest, '\uFEFF' + lines.join('\n'), { flag: 'wx' });
        defines.DBFORESTER_PAYLOAD = manifest;
        return false;
      },
    });
  } finally {
    await fs.rm(temporary, { recursive: true, maxRetries: 3 });
  }
}
