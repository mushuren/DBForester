import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium, type Browser, type Page, type Request } from 'playwright';
import { Fixtures, Service, HttpClient, createConnection, port, root, until } from './harness.js';
import { DesktopRuntime } from './desktop-runtime.js';
import { BrowserJourney } from './browser-journey.js';

const directory = path.join(root, 'artifacts/resource-name-input', 'run-' + Date.now());
await fs.mkdir(directory, { recursive: true });
const fixtures = new Fixtures(path.join(directory, 'mongo'), path.join(root, '.runtime/mongodb-win32-x86_64-windows-8.0.38/bin'));
const records: Record<string, unknown>[] = [];
let mongo: Awaited<ReturnType<Fixtures['standalone']>>;

async function inspect(surface: 'web' | 'desktop') {
  const service = surface === 'web' ? new Service(path.join(directory, 'web-data'), path.join(root, '.runtime/desktop/win32-x64/database-tools/bin'), await port(), 'web') : undefined;
  const desktop = surface === 'desktop' ? new DesktopRuntime(path.join(directory, 'desktop-home'), createRequire(import.meta.url)('electron'), [root, '--force-device-scale-factor=1']) : undefined;
  let browser: Browser | undefined, page: Page | undefined, current = 'setup';
  try {
    if (service) { await service.start(); browser = await chromium.launch({ channel: 'msedge', headless: true }); page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); }
    else page = await desktop!.start();
    const p = page; p.setDefaultTimeout(15000);
    const url = service?.url ?? desktop!.url, http = new HttpClient(url);
    const errors: string[] = [], executions: { database: string; command: Record<string, unknown> }[] = [];
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', (r: Request) => { if (r.method() === 'POST' && r.url().endsWith('/execute')) executions.push(r.postDataJSON()); });
    const password = 'Names-' + randomBytes(16).toString('hex');
    const instance = JSON.parse(await fs.readFile(service ? path.join(service.directory, 'instance.json') : path.join(desktop!.home, 'data/instance.json'), 'utf8'));
    await http.call('POST', '/api/auth/setup', { username: 'acceptance-admin', password, setup_token: instance.bootstrapToken });
    await http.call('POST', '/api/auth/login', { username: 'acceptance-admin', password });
    const cid = await createConnection(http, mongo.uri, '名称验收连接');
    const other = await createConnection(http, mongo.uri, '名称验收只读连接', true);
    const ui = new BrowserJourney(browser ?? desktop!.browser(), p, url, mongo.client, mongo.client, { folder: directory, standalone: mongo.uri, replica: mongo.uri }, desktop?.download.bind(desktop));
    ui.connectionId = cid; ui.connectionName = '名称验收连接';
    const db = p.locator('#resource-database'), coll = p.locator('#resource-collection');
    const options = () => p.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
    const commands = () => p.locator('[data-workspace-page="documents"]:not([hidden])');
    async function enter(id: string, name: string) { const input = p.locator('#' + id); await input.fill(name); await input.press('Enter'); assert.equal(await input.inputValue(), name); }
    async function target(database: string, collection = '') { await enter('resource-database', database); await enter('resource-collection', collection); }
    async function query(database: string, collection: string) {
      const response = p.waitForResponse(r => r.url().endsWith('/execute') && r.request().postDataJSON()?.command?.find !== undefined);
      await commands().getByRole('button', { name: '运行查询', exact: false }).click();
      const r = await response, body = r.request().postDataJSON();
      assert.equal(body.database, database); assert.equal(body.command.find, collection); assert.equal(r.status(), 200, await r.text());
    }
    async function switchConnection(name: string) {
      if (await p.getByRole('button', { name: '展开导航', exact: true }).isVisible()) await p.getByRole('button', { name: '展开导航', exact: true }).click();
      await p.locator('.connection-selector .ant-select-selector').click();
      await options().getByText(name, { exact: true }).click();
      await until(async () => await p.locator('.workspace-title').innerText() === name);
    }
    async function shot(name: string) {
      await p.waitForTimeout(350);
      const filename = surface + '-' + name + '.png', output = path.join(directory, filename);
      if (desktop) {
        const data = await desktop.application!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
        await fs.writeFile(output, Buffer.from(data, 'base64'));
      } else await p.screenshot({ path: output, animations: 'disabled' });
      return filename;
    }
    async function check(name: string, action: () => Promise<void>) {
      current = name; await action();
      records.push({ surface, name, status: 'passed', screenshot: await shot(name) });
      console.log('PASS ' + surface + ' ' + name);
    }
    await p.goto(url); await p.getByLabel('用户名', { exact: true }).fill('acceptance-admin');
    await p.getByLabel('密码', { exact: true }).fill(password); await p.getByRole('button', { name: /^登\s*录$/ }).click();
    await db.waitFor();
    await check('initial-default-and-empty-collection', async () => {
      await until(async () => await p.getByLabel('加载候选中').count() === 0);
      assert.equal(await db.inputValue(), 'admin'); assert.equal(await coll.inputValue(), '');
      await enter('resource-database', 'name_review'); assert.equal(await coll.inputValue(), '');
      await ui.nav('文档工作台', 'documents');
    });
    await check('literal-enter-ranking-and-mouse-hover', async () => {
      const before = executions.length;
      await coll.fill('一'); await options().getByText('一', { exact: true }).waitFor();
      assert.equal((await options().allTextContents())[0], '一');
      await options().getByText('一号', { exact: true }).hover(); await coll.press('Enter');
      assert.equal(executions.length, before); await query('name_review', '一');
    });
    await check('explicit-arrows-and-mouse-selection', async () => {
      await coll.fill('1004'); await options().getByText('10040', { exact: true }).waitFor();
      for (let i = 0; i < 4; i++) { await coll.press('ArrowDown'); if (await p.locator('.ant-select-dropdown:visible .ant-select-item-option-active').innerText() === '10040') break; }
      assert.equal(await p.locator('.ant-select-dropdown:visible .ant-select-item-option-active').innerText(), '10040'); await coll.press('Enter');
      assert.equal(await coll.inputValue(), '10040'); await query('name_review', '10040');
      await coll.fill('1004'); await options().getByText('21004', { exact: true }).click();
      assert.equal(await coll.inputValue(), '21004'); await query('name_review', '21004');
    });
    await check('blur-escape-tab-empty-and-raw-names', async () => {
      await coll.fill('一'); await p.locator('.workspace-header').click({ position: { x: 2, y: 2 } });
      await query('name_review', '一');
      await coll.fill('should-not-apply'); await coll.press('Escape'); assert.equal(await coll.inputValue(), '一');
      await coll.fill('1004'); await coll.press('ArrowDown'); await coll.press('ArrowDown'); await coll.press('Tab');
      assert.equal(await coll.inputValue(), '1004'); await query('name_review', '1004');
      await enter('resource-database', 'name_review'); assert.equal(await coll.inputValue(), '1004');
      await db.fill(''); await db.press('Enter'); assert.equal(await db.inputValue(), 'name_review'); assert.equal(await coll.inputValue(), '1004');
      await enter('resource-collection', ''); assert.equal(await coll.inputValue(), '');
      await enter('resource-collection', ' Case '); await query('name_review', ' Case ');
      await enter('resource-database', ' Unlisted DB '); await p.getByRole('button', { name: '刷新数据库与集合', exact: true }).click();
      assert.equal(await db.inputValue(), ' Unlisted DB ');
      await target('name_review', '一');
    });
    await check('composition-enter-does-not-switch', async () => {
      const before = executions.length;
      await coll.focus(); await coll.dispatchEvent('compositionstart', { data: '' }); await coll.fill('第一');
      await coll.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, which: 229, isComposing: true });
      await coll.dispatchEvent('compositionend', { data: '第一' });
      assert.equal(executions.length, before);
      await coll.press('Escape'); assert.equal(await coll.inputValue(), '一');
      await coll.dispatchEvent('compositionstart', { data: '' }); await coll.fill('第一'); await coll.dispatchEvent('compositionend', { data: '第一' });
      await coll.press('Enter'); await query('name_review', '第一');
    });
    await check('blur-before-execute-never-uses-old-target', async () => {
      await target('name_review', '一');
      const start = executions.length; await coll.fill('一号');
      // Pointer coordinates avoid locator retry hiding a stale-handler failure.
      const box = await commands().getByRole('button', { name: '运行查询', exact: false }).boundingBox(); assert(box);
      await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await p.waitForTimeout(500);
      assert(executions.slice(start).filter(x => x.command.find !== undefined).every(x => x.database === 'name_review' && x.command.find === '一号'));
      await query('name_review', '一号');
      const dbStart = executions.length; await db.fill('other_db');
      const dbBox = await commands().getByRole('button', { name: '运行查询', exact: false }).boundingBox(); assert(dbBox);
      await p.mouse.click(dbBox.x + dbBox.width / 2, dbBox.y + dbBox.height / 2); await p.waitForTimeout(250);
      assert.equal(await coll.inputValue(), ''); assert.equal(executions.slice(dbStart).filter(x => x.command.find !== undefined).length, 0);
    });
    await check('unlisted-existing-and-nonexistent-targets', async () => {
      const pattern = '**/api/connections/*/databases';
      await p.route(pattern, r => r.fulfill({ json: { databases: [{ name: 'admin' }] } }));
      await p.route('**/api/connections/*/databases/*/collections?names_only=true', r => r.fulfill({ json: { collections: [] } }));
      try {
        await p.getByRole('button', { name: '刷新数据库与集合', exact: true }).click();
        await db.fill('hidden_db'); await options().getByText('使用输入值：hidden_db', { exact: true }).waitFor(); await db.press('Enter');
        await coll.fill('hidden_name'); await options().getByText('使用输入值：hidden_name', { exact: true }).click();
        await query('hidden_db', 'hidden_name');
        const start = executions.length; await target('not_created_db', 'not_created_collection'); await p.waitForTimeout(150);
        assert.equal(executions.length, start);
        assert(!(await mongo.client.db('admin').admin().listDatabases()).databases.some(d => d.name === 'not_created_db'));
        await p.getByRole('button', { name: '刷新数据库与集合', exact: true }).click();
        assert.equal(await db.inputValue(), 'not_created_db'); assert.equal(await coll.inputValue(), 'not_created_collection');
        await query('not_created_db', 'not_created_collection');
        assert(!(await mongo.client.db('admin').admin().listDatabases()).databases.some(d => d.name === 'not_created_db'));
      } finally { await p.unroute(pattern); await p.unroute('**/api/connections/*/databases/*/collections?names_only=true'); }
    });
    await check('metadata-failure-retains-manual-target', async () => {
      await target('name_review', '一');
      const patterns = ['**/api/connections/*/databases', '**/api/connections/*/databases/*/collections?names_only=true'];
      for (const pattern of patterns) await p.route(pattern, r => r.fulfill({ status: 503, json: { error: { code: 'TEST_METADATA', message: '隔离验收：候选加载失败' } } }));
      try {
        await p.getByRole('button', { name: '刷新数据库与集合', exact: true }).click();
        await p.locator('.toolbar-error').getByText('隔离验收：候选加载失败', { exact: true }).waitFor();
        assert.equal(await db.inputValue(), 'name_review'); assert.equal(await coll.inputValue(), '一'); await query('name_review', '一');
      } finally { for (const pattern of patterns) await p.unroute(pattern); }
    });
    await check('late-collection-response-isolated-by-database', async () => {
      let release = () => {}, arrived = () => {};
      const gate = new Promise<void>(r => release = r), started = new Promise<void>(r => arrived = r);
      const pattern = '**/api/connections/*/databases/name_review/collections?names_only=true';
      await p.route(pattern, async r => { arrived(); await gate; await r.fulfill({ json: { collections: [{ name: 'OLD_RESPONSE' }] } }).catch(() => {}); });
      try {
        await p.getByRole('button', { name: '刷新数据库与集合', exact: true }).click(); await started;
        await enter('resource-database', 'other_db'); assert.equal(await coll.inputValue(), '');
        await enter('resource-collection', 'other'); release(); await p.waitForTimeout(250);
        assert.equal(await coll.inputValue(), 'other'); await coll.fill('');
        await p.waitForTimeout(150); assert(!(await options().allTextContents()).includes('OLD_RESPONSE'));
        await coll.press('Escape'); await query('other_db', 'other');
      } finally { release(); await p.unroute(pattern); }
    });
    await check('connection-change-clears-pending-and-initializes-once', async () => {
      await coll.fill('old-pending'); await switchConnection('名称验收只读连接');
      await until(async () => await p.getByLabel('加载候选中').count() === 0);
      assert.equal(await db.inputValue(), 'admin'); assert.equal(await coll.inputValue(), '');
      await target('name_review', '一'); await ui.nav('文档工作台', 'documents');
      await commands().getByRole('button', { name:'更多文档操作' }).click();
      assert(await p.getByRole('menuitem', { name: '按筛选批量更新', exact: true }).isDisabled());
      await p.locator('.workspace-header').click({position:{x:2,y:2}});
      await ui.nav('用户与角色', 'principals'); assert(await p.getByRole('button', { name: '创建用户', exact: true }).isDisabled());
      await switchConnection('名称验收连接'); assert.equal(await db.inputValue(), 'admin'); assert.equal(await coll.inputValue(), '');
      assert(other !== cid);
    });
    await check('late-database-response-isolated-by-connection', async () => {
      let release = () => {}, arrived = () => {};
      const gate = new Promise<void>(r => release = r), started = new Promise<void>(r => arrived = r);
      const pattern = '**/api/connections/' + cid + '/databases';
      await p.route(pattern, async r => { arrived(); await gate; await r.fulfill({ json: { databases: [{ name: 'OLD_CONNECTION' }] } }).catch(() => {}); });
      try {
        await p.getByRole('button', { name: '刷新数据库与集合', exact: true }).click(); await started;
        await switchConnection('名称验收只读连接');
        await until(async () => await p.getByLabel('加载候选中').count() === 0);
        release(); await p.waitForTimeout(150); assert.equal(await db.inputValue(), 'admin'); assert.equal(await coll.inputValue(), '');
        await db.fill(''); assert(!(await options().allTextContents()).includes('OLD_CONNECTION')); await db.press('Escape');
      } finally { release(); await p.unroute(pattern); }
      await switchConnection('名称验收连接');
    });
    await check('cluster-database-blur-before-command', async () => {
      await ui.nav('集群与诊断', 'cluster'); await p.getByRole('tab', { name: '运行诊断', exact: true }).click();
      await p.getByRole('button', { name: 'Profiler 状态', exact: true }).click();
      const input = p.locator('#cluster-database');
      await input.fill('name_review');
      // Blur commits the new database and temporarily disables execution during its permission check.
      const before = executions.length;
      await input.blur();
      const execute = p.getByRole('button', { name: '执行 Profiler 状态', exact: false });
      await until(async () => await execute.isEnabled() && await input.inputValue() === 'name_review');
      assert.equal(executions.length,before);
      const response = p.waitForResponse(r => r.url().endsWith('/execute') && r.request().postDataJSON()?.command?.profile !== undefined);
      await execute.click();
      assert.equal((await response).request().postDataJSON().database, 'name_review');
      assert.equal((await response).status(),200);
      assert.equal((await response).request().postDataJSON().confirmation,undefined);
      assert.equal(await p.locator('.confirm-content').count(),0);
      await input.fill(''); await input.press('Enter'); assert.equal(await input.inputValue(), 'name_review');
    });
    await check('principal-scope-preview-confirmation-and-grants', async () => {
      await ui.nav('用户与角色', 'principals');
      const scope = p.getByRole('combobox', { name: '列表数据库范围', exact: true });
      const start = executions.length; await scope.fill('hidden_db'); await p.waitForTimeout(150);
      assert.equal(executions.length, start);
      await p.getByRole('button', { name: '刷新列表', exact: false }).click();
      await until(async () => executions.slice(start).some(x => x.command.usersInfo !== undefined));
      assert(executions.slice(start).filter(x => x.command.usersInfo !== undefined).every(x => x.database === 'hidden_db'));
      await p.getByRole('button', { name: '创建用户', exact: true }).click();
      const drawer = p.getByRole('dialog', { name: '创建用户', exact: true });
      await drawer.getByRole('textbox', { name: '用户名', exact: true }).fill('name-test-' + surface);
      await drawer.getByLabel('新密码', { exact: true }).fill('Isolated-' + randomBytes(12).toString('hex'));
      const grantDb = drawer.getByRole('combobox', { name: '待授权角色所属库', exact: true });
      await grantDb.fill('name_review'); await grantDb.press('Enter');
      const roleSelect = drawer.getByRole('combobox', { name: '选择角色', exact: true });
      await until(async () => !await roleSelect.isDisabled()); await roleSelect.click();
      await options().filter({ hasText: /^name_review \/ read ·/ }).first().click();
      await grantDb.fill(''); await drawer.getByRole('button', { name: '添加角色', exact: true }).click({ force: true });
      assert(await drawer.getByRole('button', { name: '添加角色', exact: true }).isDisabled());
      await grantDb.fill('name_review'); await grantDb.press('Enter'); await until(async () => !await roleSelect.isDisabled());
      await roleSelect.click(); await options().filter({ hasText: /^name_review \/ read ·/ }).first().click();
      await drawer.getByRole('button', { name: '添加角色', exact: true }).click();
      const targetDb = drawer.getByRole('combobox', { name: '创建目标所属库', exact: true });
      await targetDb.fill('name_review');
      await drawer.getByRole('button', { name: '预览变更', exact: true }).click();
      const preview = p.getByRole('dialog', { name: '预览变更', exact: true });
      await preview.waitFor(); assert(await preview.getByRole('button', { name: '创建账号', exact: true }).isDisabled());
      assert(!executions.some(x => x.command.createUser === 'name-test-' + surface));
      await preview.getByRole('textbox').fill('name-test-' + surface); await preview.getByRole('button', { name: '创建账号', exact: true }).click();
      await p.getByRole('dialog', { name: '操作结果', exact: true }).getByText('已执行，核对一致', { exact: true }).waitFor();
      const created = executions.find(x => x.command.createUser === 'name-test-' + surface);
      assert.equal(created?.database, 'name_review'); assert.deepEqual(created?.command.roles, [{ db: 'name_review', role: 'read' }]);
      await p.getByRole('dialog', { name: '操作结果', exact: true }).getByRole('button', { name: /^关\s*闭$/ }).last().click();
    });
    await check('form-empty-validation-and-disabled-external-database', async () => {
      await p.getByRole('button', { name: '创建用户', exact: true }).click();
      const drawer = p.getByRole('dialog', { name: '创建用户', exact: true });
      await drawer.getByRole('combobox', { name: '创建目标所属库', exact: true }).fill('');
      const start = executions.length; await drawer.getByRole('button', { name: '预览变更', exact: true }).click();
      await drawer.getByRole('alert').waitFor(); assert(executions.slice(start).every(x => x.command.rolesInfo !== undefined));
      await drawer.getByRole('combobox', { name: '认证方式', exact: true }).press('ArrowDown');
      await options().getByText('外部身份（$external）', { exact: true }).click();
      const dbInput = drawer.getByRole('combobox', { name: '创建目标所属库', exact: true });
      assert(await dbInput.isDisabled()); assert.equal(await dbInput.inputValue(), '$external');
      await drawer.getByRole('button', { name: /^关\s*闭$/ }).last().click(); await p.getByRole('button', { name: '放弃更改', exact: true }).click();
    });
    await check('privilege-database-free-input-and-restrictions', async () => {
      await p.getByRole('tab', { name: '数据库角色', exact: true }).click(); await p.getByRole('button', { name: '创建角色', exact: true }).click();
      const drawer = p.getByRole('dialog', { name: '创建角色', exact: true });
      const owner = drawer.getByRole('combobox', { name: '创建目标所属库', exact: true });
      await owner.fill('admin'); await owner.press('Enter');
      await drawer.getByRole('textbox', { name: '角色名', exact: true }).fill('name-role-' + surface);
      await drawer.getByRole('button', { name: '添加权限', exact: true }).click();
      const resource = drawer.getByRole('combobox', { name: '权限 1 数据库', exact: true });
      await resource.fill('not_created_db'); await resource.press('Enter');
      await drawer.getByRole('combobox', { name: '权限 1 允许操作', exact: true }).click();
      await options().filter({ hasText: /find/ }).first().click(); await drawer.getByRole('textbox', { name: '角色名', exact: true }).click();
      await drawer.getByRole('button', { name: '预览变更', exact: true }).click();
      const preview = p.getByRole('dialog', { name: '预览变更', exact: true }); await preview.waitFor();
      await preview.getByText('not_created_db', { exact: false }).first().waitFor();
      await preview.getByRole('button', { name: '返回修改', exact: true }).click();
      await owner.fill('name_review'); await owner.press('Enter'); assert(await resource.isDisabled());
      await drawer.getByRole('button', { name: /^关\s*闭$/ }).last().click(); await p.getByRole('button', { name: '放弃更改', exact: true }).click();
      assert(!executions.some(x => x.command.createRole === 'name-role-' + surface));
    });
    await check('initial-fallback-late-list-and-edited-draft', async () => {
      // Only this isolated test instance confirms discarding its own drafts on reload.
      if (desktop) await desktop.application!.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
      const pattern = '**/api/connections/*/databases';
      await p.route(pattern, r => r.fulfill({ json: { databases: [{ name: 'other_db' }, { name: 'name_review' }] } }));
      await p.reload(); await db.waitFor(); await until(async () => await db.inputValue() === 'other_db');
      assert.equal(await coll.inputValue(), ''); await p.unroute(pattern);
      let release = () => {}, arrived = () => {};
      const gate = new Promise<void>(r => release = r), started = new Promise<void>(r => arrived = r);
      await p.route(pattern, async r => { arrived(); await gate; await r.fulfill({ json: { databases: [{ name: 'late_default' }] } }).catch(() => {}); });
      try {
        await p.reload(); await db.waitFor(); await started; await db.fill('manual_before_list'); release(); await p.waitForTimeout(250);
        assert.equal(await db.inputValue(), 'manual_before_list'); assert(await db.evaluate(element => element === document.activeElement)); await db.press('Escape'); assert.equal(await db.inputValue(), 'admin');
        await enter('resource-database', 'name_review');
      } finally { release(); await p.unroute(pattern); }
      await p.route(pattern, r => r.fulfill({ json: { databases: [] } }));
      try { await p.reload(); await db.waitFor(); await until(async () => await p.getByLabel('加载候选中').count() === 0); assert.equal(await db.inputValue(), 'admin'); }
      finally { await p.unroute(pattern); }
      let confirmRelease = () => {}; const confirmGate = new Promise<void>(r => confirmRelease = r);
      await p.route(pattern, async r => { await confirmGate; await r.fulfill({ json: { databases: [{ name: 'late_default' }] } }).catch(() => {}); });
      try { await p.reload(); await db.waitFor(); await db.focus(); await db.press('ControlOrMeta+A'); confirmRelease(); await p.waitForTimeout(250); assert.equal(await db.inputValue(), 'admin'); assert(await db.evaluate(element => element === document.activeElement)); await db.press('Enter'); }
      finally { confirmRelease(); await p.unroute(pattern); }
    });
    for (const [width, height, zoom] of surface === 'web' ? [[1440, 1000, 1], [390, 844, 1]] : [[1440, 1000, 1], [1000, 700, 1], [1000, 700, 1.25]]) {
      await check('layout-' + width + 'x' + height + '-' + zoom, async () => {
        if (desktop) await desktop.application!.evaluate(({ BrowserWindow }, size) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(size.width, size.height); w.webContents.setZoomFactor(size.zoom); }, { width, height, zoom });
        else await p.setViewportSize({ width, height });
        await target('name_review', '一'); await ui.nav('文档工作台', 'documents');
        await p.getByRole('dialog', { name: '工作台导航', exact: true }).waitFor({ state: 'hidden' });
        await p.evaluate(() => window.scrollTo(0, 0)); await coll.click(); await coll.fill('一');
        await options().getByText('一号', { exact: true }).waitFor();
        const geometry = await p.locator('.resource-toolbar').evaluate(e => {
          return [...e.querySelectorAll('input,button'), ...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden)')].every(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth + 1; });
        });
        assert(geometry); assert.equal(await p.locator('.page-heading:visible p').count(), 0);
      });
      await coll.press('Escape');
      await check('layout-cluster-' + width + 'x' + height + '-' + zoom, async () => {
        await ui.nav('集群与诊断', 'cluster');
        await p.getByRole('dialog', { name: '工作台导航', exact: true }).waitFor({ state: 'hidden' });
        const input = p.locator('#cluster-database');
        await input.fill('custom_target');
        await options().getByText('使用输入值：custom_target', { exact: true }).waitFor();
        const box = await input.boundingBox(); assert(box && box.x >= 0 && box.x + box.width <= 1 + await p.evaluate(() => innerWidth));
      });
      await p.locator('#cluster-database').press('Escape');
      await check('layout-principals-' + width + 'x' + height + '-' + zoom, async () => {
        await ui.nav('用户与角色', 'principals');
        await p.getByRole('dialog', { name: '工作台导航', exact: true }).waitFor({ state: 'hidden' });
        await p.getByRole('button', { name: '创建用户', exact: true }).click();
        const input = p.getByRole('dialog', { name: '创建用户', exact: true }).getByRole('combobox', { name: '创建目标所属库', exact: true });
        await input.click(); await input.fill('自定义名称'); await options().getByText('使用输入值：自定义名称', { exact: true }).waitFor();
        await p.waitForTimeout(350);
        const box = await input.boundingBox(); assert(box && box.x >= 0 && box.x + box.width <= 1 + await p.evaluate(() => innerWidth));
      });
      const editor = p.getByRole('dialog', { name: '创建用户', exact: true });
      await editor.getByRole('combobox', { name: '创建目标所属库', exact: true }).press('Escape');
      await editor.getByRole('button', { name: /^关\s*闭$/ }).last().click(); await editor.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    records.push({ surface, name: current, status: 'failed', error: String(error) });
    if (page) { await fs.writeFile(path.join(directory, surface + '-failure.txt'), (await page.locator('body').ariaSnapshot({ timeout: 3000 }).catch(() => '页面状态无法读取')).replace(/Isolated-[a-f0-9]+/g, '[隔离密码已隐藏]')); await page.screenshot({ path: path.join(directory, surface + '-failure.png') }).catch(() => {}); }
    throw error;
  } finally { await browser?.close(); await service?.close(); await desktop?.close(); }
}
try {
  mongo = await fixtures.standalone();
  for (const name of ['第一', '一号', '一', '21004', '10040', '1004', ' Case ']) await mongo.client.db('name_review').collection(name).insertOne({ name });
  await mongo.client.db('other_db').collection('other').insertOne({ name: 'other' });
  await mongo.client.db('hidden_db').collection('hidden_name').insertOne({ name: 'hidden' });
  for (const surface of ['web', 'desktop'] as const) if (!process.argv[2] || process.argv[2] === surface) await inspect(surface);
} catch (error) { process.exitCode = 1; console.error(error); }
finally {
  await fixtures.close();
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ records, limitations: ['macOS、Linux 未实机验证', '中文输入法使用浏览器 composition 事件验证，未人工操作系统输入法'] }, null, 2));
  console.log('RESULT ' + directory);
}
