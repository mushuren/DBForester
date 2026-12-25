import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = process.argv[2];
if (target !== 'server' && target !== 'desktop') throw new Error('构建目标须为 server 或 desktop。');

function git(args: string[]): string | null {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

// A source archive unpacked inside another checkout must not inherit its commit.
const inRepository = git(['rev-parse', '--show-prefix']) === '';
const commit = inRepository ? git(['rev-parse', 'HEAD']) : null;
const builtAt = new Date().toISOString();
const status = target === 'desktop' && inRepository ? git(['status', '--porcelain']) : null;
const info = target === 'desktop'
  ? { builtAt, commit, dirty: status === null ? null : status.length > 0 }
  : { builtAt, commit, version: JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version };
const destination = path.join(root, 'dist', target, 'build-info.json');
await fs.mkdir(path.dirname(destination), { recursive: true });
await fs.writeFile(destination, JSON.stringify(info, null, 2) + '\n');
console.log(target === 'desktop' ? '已生成桌面构建信息。' : '已生成 Web 构建信息。');
