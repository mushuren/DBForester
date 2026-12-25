import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { BSON } from 'mongodb';
import { BrowserJourney } from './browser-journey.js';
import { createConnection, directories, Fixtures, HttpClient, port, root, Service, until } from './harness.js';

const folder = path.join(root, 'artifacts/database-list', String(Date.now()));
const binaries = await directories();
const fixtures = new Fixtures(path.join(folder, 'mongo'), binaries.mongo);
const service = new Service(path.join(folder, 'instance'), binaries.tools, await port());
const passed: string[] = [];
let browser: Pick<Browser, 'newPage' | 'close'> | undefined, page: Page | undefined;
try {
  const { client, uri } = await fixtures.standalone();
  const names = Array.from({ length: 18 }, (_, index) => 'reports_' + String(index + 1).padStart(2, '0'));
  for (const [index, name] of names.entries()) {
    await client.db(name).collection('records').insertMany(Array.from({ length: index + 1 }, (_, n) => ({ n })));
  }
  await service.start();
  const http = new HttpClient(service.url), { password } = await service.setup(http);
  const cid = await createConnection(http, uri, '统计验收');
  const other = await createConnection(http, uri, '只读验收', true);
  const admin = client.db('admin');
  const restricted = new URL(uri);
  restricted.username = 'list-only';
  restricted.password = randomBytes(16).toString('hex');
  await admin.command({
    createRole: 'list-only', roles: [],
    privileges: [{ resource: { db: names[0], collection: '' }, actions: ['listCollections'] }],
  });
  await admin.command({
    createUser: restricted.username, pwd: restricted.password,
    roles: [{ role: 'list-only', db: 'admin' }, { role: 'read', db: names[1] }],
  });
  const limited = await createConnection(http, restricted.href, '部分授权', true);
  const endpoint = '/api/connections/' + limited + '/databases';
  const authorized = await http.call('GET', endpoint);
  assert.deepEqual(authorized.databases.map((db: {name:string}) => db.name).sort(), names.slice(0, 2));
  await http.call('GET', endpoint + '/' + names[0] + '/stats', undefined, 403);
  const allowed = endpoint + '/' + names[1] + '/stats';
  await http.call('GET', allowed);
  await admin.command({
    configureFailPoint: 'failCommand', mode: { times: 1 },
    data: { failCommands: ['dbStats'], blockConnection: true, blockTimeMS: 7000 },
  });
  const timeout = await http.call('GET', allowed, undefined, 504);
  assert.equal(timeout.error.code, 'DATABASE_STATS_TIMEOUT');
  await http.call('GET', allowed);
  passed.push('authorized-databases-and-timeout');
  console.log('PASS authorized-databases-and-timeout');
  browser = service.desktop?.browser() ?? await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
  const p = page = service.desktop?.page ?? await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const ui = new BrowserJourney(browser, p, service.url, client, client, { folder, standalone: uri, replica: uri });
  const list = p.locator('.database-list'), search = list.getByLabel('搜索数据库名称');
  const tab = (name: string) => p.getByRole('tab', { name, exact: true });
  const button = (name: string) => p.getByRole('button', { name, exact: true });
  const refresh = () => button('刷新数据库与集合').click();
  const toolbarDb = p.locator('#resource-database'), toolbarColl = p.locator('#resource-collection');
  const row = (name: string) => list.getByRole('row').filter({ has: button(name) });
  const capture = async (name: string) => {
    await p.screenshot({ path: path.join(folder, name + '.png'), animations: 'disabled', fullPage: true });
    passed.push(name);
    console.log('PASS', name);
  };
  const switchConnection = async (name: string) => {
    await p.locator('.connection-selector .ant-select-selector').click();
    await p.locator('.ant-select-dropdown:visible').getByText(name, { exact: true }).click();
    await until(async () => await p.locator('.workspace-title').innerText() === name);
    await ui.nav('数据库与集合', 'databases');
  };
  await p.goto(service.url);
  await p.getByLabel('用户名', { exact: true }).fill('acceptance-admin');
  await p.getByLabel('密码', { exact: true }).fill(password);
  await p.getByRole('button', { name: /^登\s*录/ }).click();
  await toolbarDb.waitFor();
  await ui.nav('数据库与集合', 'databases');
  await row('admin').getByText('当前').waitFor();
  await row('reports_01').getByRole('cell').nth(2).getByText('1', { exact: true }).waitFor();
  await list.getByRole('status').waitFor({ state: 'hidden' });
  assert.equal(await tab('数据库列表').getAttribute('aria-selected'), 'true');
  const stats = BSON.EJSON.deserialize(await http.call('GET', '/api/connections/' + cid + '/databases/reports_01/stats'));
  const actual = await client.db('reports_01').command({ dbStats: 1 });
  for (const key of ['collections', 'objects', 'storageSize', 'indexSize']) assert.equal(stats[key], actual[key]);
  assert.equal(await list.locator('.database-name').count(), 15);
  await capture('01-overview');

  await search.fill('REPORTS_');
  await list.getByRole('columnheader', { name: /文档数量/ }).click();
  await list.getByRole('columnheader', { name: /文档数量/ }).click();
  assert.equal(await list.locator('.database-name button').first().innerText(), 'reports_18');
  await list.locator('.ant-pagination-item-2').click();
  await button('reports_02').click();
  await button('records').waitFor();
  assert.equal(await toolbarDb.inputValue(), 'reports_02');
  assert.equal(await tab('集合管理').getAttribute('aria-selected'), 'true');
  await capture('02-collections');
  await button('records').click();
  await p.locator('[data-workspace-page="documents"]:visible').waitFor();
  assert.equal(await toolbarColl.inputValue(), 'records');
  await ui.nav('数据库与集合', 'databases');
  await tab('数据库列表').click();
  await row('reports_02').getByText('当前').waitFor();
  assert.equal(await search.inputValue(), 'REPORTS_');
  assert.equal(await list.locator('.ant-pagination-item-active').innerText(), '2');
  assert.equal(await list.locator('.database-name button').first().innerText(), 'reports_03');
  await button('reports_01').click();
  await button('records').waitFor();
  assert.equal(await toolbarColl.inputValue(), '');
  await ui.selectResource('resource-database', 'reports_05');
  await button('records').waitFor();
  await tab('数据库列表').click();
  await list.locator('.ant-select-selector').click();
  await p.locator('.ant-select-dropdown:visible').getByText('显示全部', { exact: true }).click();
  await row('reports_05').getByText('当前').waitFor();
  assert.equal(await list.locator('.database-name').count(), 18);
  await search.fill('no_results');
  await list.getByText('没有匹配的数据库').waitFor();
  await search.fill('');
  await capture('03-restored-all');

  const createButton = p.getByRole('button', { name: '创建数据库 / 集合' });
  await createButton.click();
  const create = p.getByRole('dialog', { name: '创建数据库 / 集合', exact: true });
  await create.getByLabel('数据库名称').fill('drop_test');
  await create.getByLabel('集合名称').fill('items');
  await create.getByRole('button', { name: /^执\s*行/ }).click();
  await ui.confirm();
  await button('drop_test').click();
  await button('items').waitFor();
  await button('删除数据库').click();
  const confirmation = p.getByRole('dialog').filter({ has: p.locator('.confirm-content') });
  await confirmation.waitFor();
  assert.equal(await confirmation.locator('.confirm-token').innerText(), 'drop_test');
  assert(await confirmation.locator('.ant-modal-confirm-btns button').last().isDisabled());
  await confirmation.locator('.ant-modal-confirm-btns button').first().click();
  await confirmation.waitFor({ state: 'hidden' });
  assert.equal((await client.db('drop_test').listCollections().toArray()).length, 1);
  await button('删除数据库').click();
  await ui.confirm();
  await list.waitFor();
  await row('admin').getByText('当前').waitFor();
  assert.equal(await button('drop_test').count(), 0);
  assert.equal((await client.db('drop_test').listCollections().toArray()).length, 0);
  await capture('04-drop-and-refresh');

  const base = '**/api/connections/' + cid + '/databases';
  for (const [name, status, message] of [['reports_01', 403, 'MongoDB 权限不足。'], ['reports_02', 504, '统计超时']] as const) {
    await p.route(base + '/' + name + '/stats', route => route.fulfill({ status, json: { error: { message } } }), { times: 1 });
  }
  await refresh();
  await row('reports_01').getByText('MongoDB 权限不足。').waitFor();
  await row('reports_02').getByText('统计超时').waitFor();
  await capture('05-partial-errors');
  for (const name of names.slice(0, 2)) {
    await button('重试 ' + name + ' 的统计').click();
    await row(name).getByRole('cell').nth(2).getByText(String(names.indexOf(name) + 1), { exact: true }).waitFor();
  }
  await p.route(base, r => r.fulfill({ json: { databases: [] } }), { times: 1 });
  await refresh();
  await list.getByText('当前连接没有可见的数据库').waitFor();
  await capture('06-empty');
  await refresh();
  await row('reports_01').waitFor();
  await list.getByRole('status').waitFor({ state: 'hidden' });
  if (!service.desktop) {
    await p.setViewportSize({ width: 390, height: 844 });
    await list.locator('.database-metrics').first().waitFor();
    assert.equal(await list.locator('.database-metrics').first().locator('dd').count(), 4);
    await list.locator('.database-sort .ant-select-selector').click();
    await p.locator('.ant-select-dropdown:visible').getByText('数据库名称升序', { exact: true }).click();
    await until(async () => await list.locator('.database-name button').first().innerText() === 'admin');
  } else {
    await service.desktop.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 700));
    await until(async () => p.evaluate(() => window.innerWidth <= 1000));
  }
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
  await capture('07-narrow');
  if (!service.desktop) await p.setViewportSize({ width: 1440, height: 1000 });
  else await service.desktop.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1000));
  await list.getByRole('columnheader', { name: /数据库名称/ }).waitFor();

  const many = Array.from({ length: 500 }, (_, n) => ({ name: 'bulk_' + n }));
  await p.route(base, r => r.fulfill({ json: { databases: many } }));
  let release!: () => void, started = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await p.route(base + '/bulk_*/stats', async route => {
    started++;
    await gate;
    await route.fulfill({ json: { collections: 7, objects: 123456, storageSize: 500, indexSize: 32 } }).catch(() => {});
  });
  await refresh();
  await until(async () => started >= 4);
  await search.fill('bulk_');
  await list.locator('.database-name').first().waitFor();
  assert.equal(started, 4);
  await switchConnection('只读验收');
  release();
  await row('admin').waitFor();
  assert.equal(started, 4);
  assert.equal(await search.inputValue(), '');
  assert.equal(await list.locator('.database-name').count(), 15);
  assert(await createButton.isDisabled());
  assert.equal(await list.getByText(/bulk_/).count(), 0);
  await row('reports_01').getByRole('cell').nth(2).getByText('1', { exact: true }).waitFor();
  assert.notEqual(cid, other);
  await capture('08-read-only-isolated');
  await Promise.all(ui.responses);
  assert.deepEqual(ui.pageErrors, []);
  assert.deepEqual(ui.apiErrors.map(error => error.status).sort(), [403, 504]);
} catch (error) {
  await page?.screenshot({ path: path.join(folder, 'failure.png'), fullPage: true }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await service.close();
  await fixtures.close();
  await fs.writeFile(path.join(folder, 'results.json'), JSON.stringify({ passed, desktop: !!service.desktop }, null, 2));
  console.log('验收记录', folder);
}
