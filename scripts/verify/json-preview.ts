import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { BrowserJourney } from './browser-journey.js';
import { createConnection, directories, Fixtures, HttpClient, port, root, Service, until } from './harness.js';

const folder = path.join(root, 'artifacts/json-preview', String(Date.now()));
const binaries = await directories();
const fixtures = new Fixtures(path.join(folder, 'mongo'), binaries.mongo);
const service = new Service(path.join(folder, 'instance'), binaries.tools, await port());
let browser: Pick<Browser, 'newPage' | 'close'> | undefined, page: Page | undefined;
try {
  const mongo = await fixtures.standalone();
  const db = mongo.client.db('library');
  await db.collection('fs.files').insertOne({
    filename: 'preview.txt', length: 0, chunkSize: 261120, uploadDate: new Date(),
    metadata: { title: 'Example', active: false, count: 42 },
  });
  await db.collection('fs.files').insertOne({
    filename: 'dense.txt', length: 0, chunkSize: 261120, uploadDate: new Date(),
    metadata: { flags: Array<boolean>(28_000).fill(true) },
  });
  await service.start();
  const api = new HttpClient(service.url), { password } = await service.setup(api);
  await createConnection(api, mongo.uri, '预览验收');
  browser = service.desktop?.browser() ?? await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
  const p = page = service.desktop?.page ?? await browser.newPage({ viewport: { width: 1480, height: 960 } });
  const ui = new BrowserJourney(browser, p, service.url, mongo.client, mongo.client, { folder, standalone: mongo.uri, replica: mongo.uri });
  // Observe the exact clipboard payload without modifying the user's clipboard.
  await p.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(value: string) { (window as Window & { copied?: string }).copied = value; },
    } });
  });
  await ui.login(p, 'acceptance-admin', password);
  // Resource changes intentionally remount the overview. Keep the target fixed when testing menu navigation.
  await ui.selectResource('resource-database', 'library');
  await ui.nav('实例概览', 'overview');
  const pane = p.locator('[data-workspace-page="overview"]:visible');
  const details = pane.locator('details').filter({ hasText: '查看原始实例状态' });
  const pre = details.locator('.json-preview-text');
  const sample = {
    hello: {
      topologyVersion: { processId: { $oid: '6afaeae006f56e1732784f63' }, counter: { $numberInt: '5' } },
      isWritablePrimary: true, localTime: { $date: { $numberLong: '1732140000000' } },
      name: '5', optional: null, note: '<em>hello</em>', custom: { $numberInt: '5' },
    },
    buildInfo: { version: '8.0.0' },
    serverStatus: { connections: { current: { $numberLong: '70' } }, uptime: 123.5 },
    metrics: ['first'],
  };
  const pretty = () => JSON.stringify(sample, null, 2);
  const lines = 11084 - pretty().split('\n').length;
  sample.metrics.push(...Array.from({ length: lines }, (_, i) => 'metric-' + i));
  let expected = pretty();
  assert.equal(expected.split('\n').length, 11084);
  await pane.getByText(/^\d+\.\d+\.\d+/).first().waitFor();
  assert.equal(await pre.locator('[data-json-token]').count(), 0);
  await details.locator('summary').click();
  await pre.locator('[data-json-token=oid]').first().waitFor({ state: 'attached' });
  await details.locator('summary').click();
  await until(async () => await pre.locator('[data-json-token]').count() === 0);
  console.log('PASS 隔离实例原始状态按需高亮');

  await p.route('**/api/connections/*/overview', route => route.fulfill({ json: sample }));
  const refresh = pane.locator('.page-heading button');
  await refresh.click();
  await details.locator('summary').click();
  await details.getByText(/11084 行/).waitFor();
  await pre.locator('[data-json-token=oid]').first().waitFor({ state: 'attached' });
  assert.equal(await pre.textContent(), expected.slice(0, 32768));
  assert.equal(await pre.locator('em').count(), 0);
  const colors = await pre.evaluate(el => Object.fromEntries(Array.from(el.querySelectorAll<HTMLElement>('[data-json-token]'),
    token => [token.dataset.jsonToken, getComputedStyle(token).color])));
  assert.deepEqual(colors, {
    key: 'rgb(36, 85, 140)', string: 'rgb(19, 116, 87)', number: 'rgb(24, 92, 186)',
    boolean: 'rgb(81, 70, 184)', null: 'rgb(133, 90, 179)', oid: 'rgb(154, 84, 21)', date: 'rgb(8, 113, 113)',
  });
  assert.equal(await pre.locator('.json-syntax').evaluate(el => getComputedStyle(el).color), 'rgb(82, 97, 92)');
  assert.equal(await pre.locator('[data-json-token=string]').filter({ hasText: /^"5"$/ }).count(), 2);
  await p.screenshot({ path: path.join(folder, 'overview.png'), animations: 'disabled' });
  const expand = details.getByRole('button', { name: '展开查看 实例状态' });
  const inlineTokens = await pre.locator('[data-json-token]').count();
  const dialog = p.getByRole('dialog', { name: '实例状态', exact: true });
  const copy = async () => {
    await dialog.getByRole('button', { name: '复制全文' }).click();
    const copied = await p.evaluate(() => (window as Window & { copied?: string }).copied);
    assert(copied === expected, '复制全文必须逐字符保留所有分段');
  };
  await expand.click();
  await dialog.waitFor();
  assert(await pre.locator('[data-json-token]').count() > inlineTokens);
  await p.screenshot({ path: path.join(folder, 'expanded.png'), animations: 'disabled' });
  assert(await pre.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
  await dialog.locator('.ant-pagination-next').click();
  await until(async () => await pre.textContent() === expected.slice(32768, 65536));
  await copy();
  await p.keyboard.press('Escape');
  await expand.waitFor();
  await until(() => expand.evaluate(el => el === document.activeElement), 3000);
  assert.equal(await pane.locator('.monaco-editor').count(), 0);
  console.log('PASS 11084 行、颜色、分段、展开滚动、复制全文和焦点恢复');

  await ui.nav('GridFS 文件', 'gridfs');
  const dense = p.getByRole('group', { name: '文件元数据', exact: true });
  await dense.locator('.ant-pagination-next').waitFor();
  const flags = await dense.locator('[data-json-token=boolean]').count();
  assert(flags > 0 && flags < 1000, '收起状态下不应为整个密集数组创建节点');
  const row = p.getByRole('row').filter({ hasText: 'preview.txt' });
  await row.locator('code [data-json-token=boolean]').waitFor();
  await row.locator('.ant-table-row-expand-icon').click();
  const raw = p.getByRole('group', { name: '文件原始信息', exact: true });
  await raw.locator('[data-json-token=key]').first().waitFor();
  assert.equal(await raw.locator('[data-json-token=oid]').count(), 0);
  await ui.nav('实例概览', 'overview');
  await until(async () => await pre.textContent() === expected.slice(32768, 65536));
  console.log('PASS GridFS 元数据、普通 JSON 与切页保留分段');

  sample.metrics = ['x'.repeat(2_200_000) + '"尾部😀'];
  expected = pretty();
  await refresh.click();
  await until(async () => await pre.textContent() === expected.slice(0, 32768));
  await expand.click();
  await dialog.locator('.ant-pagination-next').click();
  await until(async () => await pre.textContent() === expected.slice(32768, 65536));
  assert.equal(await pre.locator('[data-json-token=string]').count(), 1);
  await copy();
  await p.keyboard.press('Escape');
  await expand.waitFor();
  await Promise.all(ui.responses);
  assert.deepEqual(ui.apiErrors, []);
  assert.deepEqual(ui.pageErrors, []);
  console.log('PASS 220 万字符、跨段长字符串与复制内容一致');
} catch (error) {
  await page?.screenshot({ path: path.join(folder, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await service.close();
  await fixtures.close();
  console.log('验收记录', folder);
}
