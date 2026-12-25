import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DesktopRuntime } from './desktop-runtime.js';
import { createConnection, directories, Fixtures, HttpClient, terminal, until } from './harness.js';

type MigrationContext = {
  directory: string; personal: string; exe: string; setup: string; profile: string; cache: string;
  user: string[];
  run: (file: string, args: string[], expected?: number) => Promise<void>;
  check: (name: string, action: () => Promise<void>) => Promise<void>;
};

const exists = (file: string) => fs.access(file).then(() => true, () => false);
const digest = async (file: string) => createHash('sha512').update(await fs.readFile(file)).digest('hex');

export async function verifyMigration({ directory, personal, exe, setup, profile, cache, user, run, check }: MigrationContext) {
  const target = path.join(directory, '全机 安装');
  const personalExe = path.join(personal, exe);
  const machineExe = path.join(target, exe);
  const report = path.join(directory, 'migration.ini');
  const db = path.join(profile, 'data/dbforester.sqlite3');
  const marker = path.join(cache, 'pending', 'preserved');
  const account = { username: 'migration-admin', password: randomBytes(20).toString('hex') };
  const mongo = new Fixtures(path.join(directory, 'mongodb'), (await directories()).mongo);
  const scenario = async (action: string, fault = '') => {
    await fs.writeFile(path.join(directory, 'scenario.ini'), '[test]\r\naction=' + action + '\r\nmachine=no\r\nfault=' + fault + '\r\n');
  };
  const state = async () => Promise.all([db, path.join(profile, 'data/instance.json'), marker].map(digest));
  const logs: string[] = [];
  let cid = '', job = '';
  async function launch(file: string, first = false) {
    const app = new DesktopRuntime(profile, file);
    try {
      const page = await app.start();
      const http = new HttpClient(app.url);
      if (first) {
        await page.getByLabel('用户名', { exact: true }).fill(account.username);
        await page.getByLabel('密码', { exact: true }).fill(account.password);
        await page.getByLabel('确认密码', { exact: true }).fill(account.password);
        await page.getByRole('button', { name: '创建管理员并登录' }).click();
        await page.getByRole('menuitem', { name: '连接管理', exact: false }).waitFor();
        await app.preferTray();
      } else {
        await page.getByRole('button', { name: account.username, exact: false }).waitFor();
        const behavior = await page.evaluate(async () => {
          const { dbForesterDesktop } = window as unknown as { dbForesterDesktop: import('../../src/shared/desktop.js').DesktopBridge };
          return (await dbForesterDesktop.getState()).closeBehavior;
        });
        assert.equal(behavior, 'tray');
      }
      await http.call('POST', '/api/auth/login', account);
      if (first) {
        const server = await mongo.standalone();
        cid = await createConnection(http, server.uri, '迁移验收');
        const connection = (await http.call('GET', '/api/connections')).connections[0];
        const suffix = '?source=' + connection.source_id;
        const query = { mode: 'native', database: 'qa', collection: 'records', command: { find: 'records', filter: {} } };
        await http.call('POST', '/api/connections/' + cid + '/query-history' + suffix, { query, count: 0, duration: 3 });
        await http.call('POST', '/api/connections/' + cid + '/query-favorites' + suffix, { name: '历史记录', query });
        const input = await http.upload(cid, 'input.json', Buffer.from('{"_id":1}\n'));
        const submitted = await http.call('POST', '/api/connections/' + cid + '/jobs', {
          tool: 'mongoimport', database: 'qa', collection: 'records', input_file_id: input.id, options: {},
        });
        job = (submitted.job ?? submitted).id;
      }
      const prefix = '/api/connections/' + cid;
      assert.equal((await http.call('GET', '/api/connections')).connections[0].id, cid);
      await http.call('POST', prefix + '/test', {});
      assert.equal((await http.call('GET', prefix + '/query-history')).items.length, 1);
      assert.equal((await http.call('GET', prefix + '/query-favorites')).items[0].name, '历史记录');
      const result = await terminal(http, cid, job);
      assert.equal(result.state, 'succeeded', result.error);
      logs.push(path.relative(directory, file));
    } finally {
      await app.close();
    }
  }
  function protectedRows() {
    const store = new DatabaseSync(db, { readOnly: true });
    try {
      const row = store.prepare('SELECT secret FROM connections WHERE id = ?').get(cid);
      assert(typeof row?.secret === 'string' && row.secret.length > 0 && !row.secret.includes('mongodb://'));
      const audit = store.prepare('SELECT id, action FROM audit ORDER BY id LIMIT 1').get();
      assert(audit);
      return { secret: createHash('sha256').update(row.secret).digest('hex'), audit };
    } finally {
      store.close();
    }
  }

  async function interrupt(fault: string) {
    const temp = await fs.mkdtemp(path.join(directory, 'interrupted-'));
    const child = spawn(setup, user, { windowsVerbatimArguments: true, env: { ...process.env, TEMP: temp, TMP: temp } });
    const exit = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => resolve());
    });
    try {
      await until(async () => (await fs.readFile(report, 'utf8')).includes('paused=' + fault), 150000);
      assert.equal(child.exitCode, null);
      assert.equal(await exists(personalExe), true);
    } finally {
      if (child.exitCode === null) child.kill();
      await exit;
      assert.equal(await fs.realpath(temp), temp);
      await fs.rm(temp, { recursive: true, maxRetries: 4 });
    }
  }

  const sentinel = path.join(target, '原有文件.txt');
  const expected = randomBytes(16).toString('hex');
  async function freshTarget() {
    if (await exists(target)) {
      assert.equal(await fs.realpath(target), target);
      assert.equal(await fs.readFile(sentinel, 'utf8'), expected);
      await fs.rm(target, { recursive: true, maxRetries: 3 });
    }
    await fs.mkdir(target);
    await fs.writeFile(sentinel, expected, { flag: 'wx' });
  }

  async function migrate(fault: string, result: 'failure' | 'interrupt' | 'preserve' | 'complete', fresh = false) {
    if (fresh) await freshTarget();
    console.log('MIGRATION', fault, result);
    const saved = await state();
    const source = await digest(personalExe);
    if (await exists(report)) await fs.unlink(report);
    await scenario('migrate', fault);
    if (fresh) await fs.appendFile(path.join(directory, 'scenario.ini'), 'fresh=1\r\n');
    if (result === 'interrupt') await interrupt(fault);
    else await run(setup, user, result === 'failure' ? 2 : 0);
    assert.deepEqual(await state(), saved, fault + ' 改动了 SQLite、实例密钥或更新缓存');
    assert.equal(await fs.readFile(sentinel, 'utf8'), expected);
    if (result === 'complete') {
      assert.equal(await exists(personalExe), false);
      const text = await fs.readFile(report, 'utf8');
      assert.match(text, /^phase=done\r?$/m);
      assert.match(text, /^state=\r?$/m);
    } else {
      assert.equal(await digest(personalExe), source);
    }
    if (result === 'complete' || result === 'preserve') {
      const text = await fs.readFile(report, 'utf8');
      assert.match(text, /verified=1/);
      if (fault === 'cleanup') {
        assert.match(text, /^warning=1\r?$/m);
        assert.match(text, /state=cleanup:[A-F0-9]{128}/i);
      }
      for (const name of ['start.lnk', 'desktop.lnk']) await fs.access(path.join(directory, name));
      await fs.access(machineExe);
    }
  }

  try {
    await fs.mkdir(path.dirname(marker), { recursive: true });
    await fs.writeFile(marker, randomBytes(32), { flag: 'wx' });
    await launch(personalExe, true);
    const original = protectedRows();
    for (const fault of ['extract', 'write', 'register', 'registry-path', 'registry-mode', 'product', 'version',
      'native', 'uninstaller', 'wrong-uninstaller', 'asar']) {
      await check('全机版故障 ' + fault + '，个人版可启动且资料完整', async () => {
        await migrate(fault, 'failure', true);
        assert.equal(await exists(machineExe), false);
        await launch(personalExe);
        assert.deepEqual(protectedRows(), original);
      });
    }
    await check('中途终止安装进程，保留个人版，重试补齐缺失文件及部分注册项', async () => {
      await migrate('during-write', 'interrupt', true);
      await launch(personalExe);
      await migrate('partial-registration', 'interrupt');
      await launch(personalExe);
      await migrate('before-retire', 'interrupt');
      await launch(machineExe);
    });
    await check('个人版清理失败不影响全机版启动，保留待清理状态', async () => {
      await migrate('cleanup', 'preserve');
      await launch(machineExe);
      await launch(personalExe);
    });
    await check('自动更新和变更发起身份或目标目录均不沿用待清理授权', async () => {
      await scenario('pending-update');
      await run(setup, ['/S', '--updated', '/D=' + target]);
      const plan = (await fs.readFile(path.join(directory, 'decision'), 'utf16le')).split('\n');
      assert.deepEqual(plan, ['all', target, target, '']);
      await fs.unlink(path.join(directory, 'decision'));
      await migrate('sid', 'preserve');
      await migrate('other-target', 'failure');
    });
    await check('同版本重装个人版或迁移记录损坏时保留个人版', async () => {
      await scenario('user');
      await run(setup, user);
      await migrate('reinstalled', 'preserve');
      await migrate('register', 'failure', true);
      await migrate('tamper', 'preserve');
    });
    await check('同一身份和安装包重试，重新验证、移除个人版并清除记录', async () => {
      await migrate('partial-registration', 'interrupt', true);
      await migrate('retry', 'complete');
      await launch(machineExe);
      assert.deepEqual(protectedRows(), original);
    });
    await check('首次切换成功后仅移除个人版，原账号可以使用全机版', async () => {
      await scenario('user');
      await run(setup, user);
      await migrate('first-success', 'complete', true);
      await launch(machineExe);
      assert.deepEqual(protectedRows(), original);
    });
    await fs.writeFile(path.join(directory, 'migration-results.json'), JSON.stringify({
      launches: logs, data: ['SQLite', 'instance.json', 'pending', 'encrypted connection', 'audit', 'history', 'favorite', 'task', 'tray'],
    }, null, 2));
  } finally {
    await mongo.close();
    await scenario('clear');
    await run(setup, user);
  }
}
