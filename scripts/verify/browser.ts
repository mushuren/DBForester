import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { MongoClient, type Document } from "mongodb";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { captureCopies } from "./capture-copies.js";
import { directories, Fixtures, Service, port, root } from "./harness.js";
import { BrowserJourney, type TestDocument } from "./browser-journey.js";
const directory = path.join(root, "artifacts/typescript-rebuild", "browser-" + Date.now());
fs.mkdirSync(directory, { recursive: true });
const binaries = await directories();
const fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo);
const service = new Service(path.join(directory, "instance"), binaries.tools, await port());
const records: {
    name: string;
    status: string;
    milliseconds: number;
    error?: string;
    screenshot?: string;
}[] = [];
let browser: Pick<Browser, 'newPage' | 'close'> | undefined, page: Page | undefined, journey: BrowserJourney | undefined;
async function checkBrand(p: Page, size: 36 | 45) {
    const image = p.locator('.brand img.brand-mark:visible');
    await image.waitFor();
    assert.match(await p.title(), /^DBForester\b/);
    assert.equal(await p.locator('.brand:visible strong').innerText(), 'DBForester');
    assert.deepEqual(await image.evaluate(async (element: HTMLImageElement) => {
        await element.decode();
        return [new URL(element.currentSrc).pathname, element.width, element.height];
    }), ['/brand/icon.svg', size, size]);
}
async function openSettings(p: Page) {
    await p.locator('.sidebar-bottom').getByRole('menuitem', { name: '设置' }).click();
    const about = p.getByRole('dialog', { name: '关于 DBForester' });
    await about.getByText('提交标识', { exact: true }).waitFor();
    await about.locator(':focus').waitFor({ state: 'attached' });
    return about;
}
async function check(name: string, run: () => Promise<void>) {
    const started = performance.now();
    try {
        await run();
        const screenshot = String(records.length + 1).padStart(2, "0") + ".png";
        await page!.screenshot({ path: path.join(directory, screenshot), fullPage: true });
        records.push({ name, status: "passed", milliseconds: performance.now() - started, screenshot });
        console.log("PASS " + name);
    }
    catch (error) {
        records.push({ name, status: "failed", milliseconds: performance.now() - started, error: error instanceof Error ? error.message : String(error) });
        throw error;
    }
}
try {
    const mongo = await fixtures.standalone(), replica = await fixtures.replica("journey");
    await service.start();
    if (service.desktop) {
        browser = service.desktop.browser();
        page = service.desktop.page!;
    } else {
        browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined, headless: true });
        page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    }
    const ui = new BrowserJourney(browser, page, service.url, mongo.client, replica.client, { folder: directory, standalone: mongo.uri, replica: replica.uri }, service.desktop?.download.bind(service.desktop));
    journey = ui;
    await check("首次设置入口、密码校验与管理员创建", async () => {
        const p = ui.page;
        if (!service.desktop) await p.goto(ui.url);
        await p.getByRole('heading', { name: '创建管理员', exact: true }).waitFor();
        await checkBrand(p, 45);
        assert.equal(await p.locator('link[rel="apple-touch-icon"]').getAttribute('href'), '/brand/icon.png');
        assert.equal(await p.locator('link[rel="icon"][sizes="16x16"]').getAttribute('href'), '/brand/icon-16.svg');
        await p.getByText('密码长度为 12–1024 个字符', { exact: true }).waitFor();
        const requests:string[]=[];
        const track=(request:import('playwright').Request)=>{
            const endpoint=new URL(request.url()).pathname;
            if(['/api/auth/setup','/api/auth/login','/api/auth/me'].includes(endpoint))requests.push(endpoint);
        };
        p.on('request',track);
        const setup = p.getByRole('button', { name: '创建管理员并登录' });
        if (service.desktop) {
            // The desktop host supplies setup authorization to its first window.
            assert(await setup.isEnabled());
            assert(!p.url().includes('setup_token'));
        } else {
            assert(await setup.isDisabled());
            const identity = JSON.parse(fs.readFileSync(path.join(service.directory, 'instance.json'), 'utf8'));
            await p.goto(ui.url + '/#setup_token=' + identity.bootstrapToken);
        }
        await p.getByLabel('用户名', { exact: true }).fill('journey-admin');
        await p.getByLabel('密码', { exact: true }).fill('short');
        await p.getByLabel('确认密码', { exact: true }).fill('short');
        await p.getByRole('button', { name: '创建管理员并登录' }).click();
        await p.getByText('密码至少 12 个字符', { exact: true }).waitFor();
        await p.getByLabel('密码', { exact: true }).fill(ui.password);
        await p.getByLabel('确认密码', { exact: true }).fill(ui.password);
        await p.getByRole('button', { name: '创建管理员并登录' }).click();
        await p.getByRole('menuitem', { name: '连接管理', exact: false }).waitFor();
        await checkBrand(p, 36);
        p.off('request',track);
        assert.deepEqual(requests,['/api/auth/setup','/api/auth/me']);
        assert.equal(await p.evaluate(()=>sessionStorage.getItem('dbforester.setup-token')),null);
        assert(!p.url().includes('setup_token'));
        await p.screenshot({ path: path.join(ui.fixture.folder, '01-admin-created.png'), fullPage: true });
    });
    await check("无连接时通过系统管理查看和复制当前版本", async () => {
        const p = ui.page;
        const copies = await captureCopies(p, service.desktop?.application);
        try {
            const about = await openSettings(p);
            const system = service.desktop ? '系统' : '服务端系统';
            assert.deepEqual(await about.locator('dt').allTextContents(), [system, '构建时间', '提交标识']);
            assert.equal(await about.getByRole('region', { name: '版本更新' }).count(), service.desktop ? 1 : 0);
            await about.getByRole('button', { name: '复制信息' }).click();
            await about.getByRole('button', { name: '已复制' }).waitFor();
            const [text] = await copies.take();
            if (!service.desktop) {
                const build = JSON.parse(fs.readFileSync(path.join(root, 'dist/server/build-info.json'), 'utf8'));
                await about.getByText('版本 ' + build.version, { exact: true }).waitFor();
                assert.equal(await about.locator('dd').last().innerText(), build.commit ?? '未提供');
                assert(text.includes('版本：' + build.version));
                assert(text.includes('服务端系统：' + process.platform + ' ' + process.arch));
                assert(text.includes('构建时间：' + build.builtAt));
                assert(text.includes('提交：' + (build.commit ?? '未提供')));
            } else {
                assert(text.includes('系统：'));
            }
            await p.screenshot({ path: path.join(directory, 'settings-about.png'), animations: 'disabled' });
            await about.getByRole('button', { name: /^关\s*闭$/ }).click();
            await about.waitFor({ state: 'hidden' });
        } finally {
            await copies.close();
        }
    });
    if (!service.desktop) await check("窄屏设置收起导航、读取失败重试与关闭后焦点恢复", async () => {
        const p = ui.page;
        await p.setViewportSize({ width: 375, height: 700 });
        const toggle = p.getByRole('button', { name: '展开导航' });
        await toggle.click();
        await p.route('**/api/app/info', route => route.abort(), { times: 1 });
        await p.locator('.sidebar-bottom').getByRole('menuitem', { name: '设置' }).click();
        const about = p.getByRole('dialog', { name: '关于 DBForester' });
        await about.getByText('暂时无法读取软件信息，请重试。').waitFor();
        assert(await about.getByRole('button', { name: '复制信息' }).isDisabled());
        assert(await p.getByRole('dialog', { name: '工作台导航' }).isHidden());
        await about.getByRole('button', { name: /^重\s*试$/ }).click();
        await about.getByText('服务端系统', { exact: true }).waitFor();
        assert(await about.evaluate(el => el.scrollWidth <= el.clientWidth));
        await p.screenshot({ path: path.join(directory, 'settings-narrow.png'), animations: 'disabled' });
        await p.keyboard.press('Escape');
        await about.waitFor({ state: 'hidden' });
        assert(await toggle.evaluate(el => document.activeElement === el));
        await p.setViewportSize({ width: 1440, height: 1000 });
    });
    await check("退出、错误密码提示与重新登录", async () => {
        const p = ui.page;
        await p.getByRole('button', { name: 'journey-admin', exact: false }).click();
        await p.getByRole('menuitem', { name: '退出登录', exact: false }).click();
        await p.getByRole('heading', { name: '登录管理工作台' }).waitFor();
        await checkBrand(p, 45);
        await ui.login(p, 'journey-admin', 'incorrect-password');
        await p.getByRole('alert').filter({ hasText: '用户名或密码不正确' }).waitFor();
        await p.getByLabel('密码', { exact: true }).fill(ui.password);
        await p.getByRole('button', { name: /登\s*录$/ }).click();
        await p.getByRole('menuitem', { name: '连接管理', exact: false }).waitFor();
    });
    await check("连接保存、连通性与实例概览", async () => {
        const p = ui.page;
        await ui.nav('连接管理');
        ui.connectionName = '实际流程 · 单机';
        await p.getByRole('button', { name: '新建连接', exact: false }).click();
        await p.getByLabel('连接名称', { exact: true }).fill(ui.connectionName);
        await p.getByLabel('MongoDB URI', { exact: true }).fill(ui.fixture.standalone);
        const probed = await ui.response(() => p.getByRole('button',{name:'测试连接',exact:true}).click(),r=>r.url().endsWith('/test-draft'));
        assert.equal(probed.status(),200);
        await p.locator('.draft-test-success').filter({hasText:'单机实例'}).waitFor();
        const saved = await ui.response(() => p.getByRole('button', { name: '仅保存', exact: false }).click(), r => r.url().endsWith('/api/connections') && r.request().method() === 'POST');
        const saveResponse = await saved;
        assert.equal(saveResponse.status(), 200);
        ui.connectionId = (await saveResponse.json()).id;
        await p.getByRole('dialog', { name: '新建 MongoDB 连接' }).waitFor({ state: 'hidden' });
        const tested = await ui.response(() => p.getByRole('row').filter({ hasText: ui.connectionName }).getByRole('button', { name: /测试/ }).click(), r => r.url().endsWith('/test'));
        assert.equal((await tested).status(), 200);
        await p.getByRole('button',{name:ui.connectionName,exact:true}).click();
        await p.getByText('MongoDB 版本', { exact: true }).waitFor();
        await p.screenshot({ path: path.join(ui.fixture.folder, '02-connected-overview.png'), fullPage: true });
        console.log('Connection created and tested');
    });
    await check("数据库集合、文档写入、BSON 保真与三批分页", async () => {
        const p = ui.page;
        ui.db = 'journey_browser';
        ui.coll = 'documents';
        await ui.nav('数据库与集合', 'databases');
        await p.getByRole('button', { name: '创建数据库 / 集合', exact: false }).click();
        const d = p.getByRole('dialog', { name: '创建数据库 / 集合', exact: true });
        await d.getByLabel('数据库名称', { exact: true }).fill(ui.db);
        await d.getByLabel('集合名称', { exact: true }).fill(ui.coll);
        await d.getByRole('button', { name: /^执\s*行$/ }).click();
        if (await p.getByRole('dialog').filter({has:p.locator('.confirm-content')}).waitFor({ timeout: 2500 }).then(() => true, () => false))
            await ui.confirm();
        await d.waitFor({ state: 'hidden' });
        assert((await ui.client.db(ui.db).listCollections({ name: ui.coll }).toArray()).length === 1);
        await ui.selectResource('resource-database', ui.db);
        await ui.selectResource('resource-collection', ui.coll);
        await ui.nav('文档工作台', 'documents');
        await p.getByRole('button', { name: '新增文档', exact: false }).click();
        const docs: Document[] = Array.from({ length: 237 }, (_, i) => ({ _id: i, title: '页面文档-' + i, count: i }));
        docs[0] = { _id: 0, title: '类型保真', long: { $numberLong: '9223372036854775806' }, decimal: { $numberDecimal: '1.234567890123456789' }, when: { $date: { $numberLong: '1700000000000' } }, binary: { $binary: { base64: 'YWJj', subType: '00' } }, oid: { $oid: '507f1f77bcf86cd799439011' } };
        await ui.edit('新增文档', JSON.stringify(docs));
        await p.getByRole('dialog', { name: '新增文档', exact: true }).getByRole('button', { name: /^保\s*存$/ }).click();
        await ui.confirm();
        await p.getByRole('dialog', { name: '新增文档', exact: true }).waitFor({ state: 'hidden' });
        assert.equal(await ui.client.db(ui.db).collection<TestDocument>(ui.coll).countDocuments(), 237);
        const bson = await ui.client.db(ui.db).collection<TestDocument>(ui.coll).findOne({ _id: 0 });
        assert.equal(bson!.long.toString(), '9223372036854775806');
        assert.equal(bson!.decimal.toString(), '1.234567890123456789');
        assert.equal(bson!.when.getTime(), 1700000000000);
        assert.equal(bson!.oid.toHexString(), '507f1f77bcf86cd799439011');
        await p.getByRole('spinbutton', { name: '返回上限', exact: true }).fill('237');
        const first = await ui.response(() => p.getByRole('button', { name: '运行查询', exact: false }).click(),
            r => r.url().endsWith('/execute') && r.request().postDataJSON()?.command?.find === ui.coll);
        const cursor = (await first.json()).context_id;
        assert(cursor);
        await p.locator('.dq-result-info').filter({hasText:'已加载 100 条'}).waitFor();
        const pager = p.locator('.dq-panel:visible .dq-pager');
        await pager.getByRole('combobox',{name:'每页文档数'}).press('ArrowDown');
        await p.locator('.ant-select-dropdown:visible').getByText('100 条 / 页',{exact:true}).click();
        // The fading Ant Design icon can still add "loading" to the accessible name.
        const next = pager.getByRole('button').filter({ hasText: /^下一页$/ });
        for (const [start, end] of [[101, 200], [201, 237]]) {
            const batch = await ui.response(() => next.click(), r => r.url().endsWith('/contexts/' + cursor + '/action')
                && r.request().postDataJSON()?.action === 'next');
            assert.equal((await batch.json()).result.documents.length, end - start + 1);
            await p.locator('.dq-result-info').filter({hasText:'已加载 ' + end + ' 条'}).waitFor();
            await pager.getByText('第 ' + start + '–' + end + ' 条', {exact: true}).waitFor();
        }
        assert(await next.isDisabled());
        await p.screenshot({ path: path.join(ui.fixture.folder, '03-document-pagination.png'), fullPage: true });
    });
    await check("文档修改、批量更新、删除取消、聚合与执行计划", async () => {
        const p = ui.page;
        await ui.nav('文档工作台', 'documents');
        await ui.edit('筛选条件', '{"_id":1}');
        await p.getByRole('button',{name:/更多选项/}).click();
        await ui.edit('投影', '{"title":1}');
        await p.getByRole('button', { name: '运行查询', exact: false }).click();
        await p.locator('.dq-result-info').filter({hasText:'已加载 1 条'}).waitFor();
        await p.getByRole('button',{name:'文档操作',exact:true}).first().click();
        const rowMenu = p.locator('.ant-dropdown:visible');
        if (service.desktop) assert(await p.getByRole('menubar',{name:'桌面菜单'}).getByRole('menuitem',{name:'编辑',exact:true}).isEnabled());
        const originalResponse = await ui.response(() => rowMenu.getByRole('menuitem', { name: /^编\s*辑$/ }).click(), r => r.url().endsWith('/execute') && r.request().postDataJSON()?.command?.singleBatch === true);
        const original = (await originalResponse.json()).result.documents[0];
        assert.equal(original.count.$numberInt, '1');
        const replacement = p.getByRole('group', { name: '替换文档', exact: true });
        await replacement.waitFor();
        await replacement.getByText('"count"', { exact: false }).first().waitFor();
        await ui.edit('替换文档', JSON.stringify({ ...original, _id: 1, title: '页面已修改' }));
        await p.getByRole('dialog', { name: '替换文档', exact: true }).getByRole('button', { name: /^保\s*存$/ }).click();
        await ui.confirm();
        await p.getByRole('dialog', { name: '替换文档', exact: true }).waitFor({ state: 'hidden' });
        assert.equal((await ui.client.db(ui.db).collection<TestDocument>(ui.coll).findOne({ _id: 1 }))!.title, '页面已修改');
        assert.equal((await ui.client.db(ui.db).collection<TestDocument>(ui.coll).findOne({ _id: 1 }))!.count, 1);
        await ui.edit('投影', '{}');
        await ui.edit('筛选条件', '{"_id":{"$gte":1,"$lte":3}}');
        await p.getByRole('button',{name:'更多文档操作'}).click();
        await p.getByRole('menuitem',{name:'按筛选批量更新',exact:true}).click();
        await ui.edit('更新操作符文档或更新管道', '{"$set":{"checked":true}}');
        await p.getByRole('dialog', { name: '按当前筛选条件批量更新', exact: true }).getByRole('button', { name: '继续确认', exact: true }).click();
        await ui.confirm();
        await p.getByRole('dialog', { name: '按当前筛选条件批量更新', exact: true }).waitFor({ state: 'hidden' });
        assert.equal(await ui.client.db(ui.db).collection<TestDocument>(ui.coll).countDocuments({ checked: true }), 3);
        await ui.edit('筛选条件', '{"_id":2}');
        await p.getByRole('button',{name:'更多文档操作'}).click();
        await p.getByRole('menuitem',{name:'按筛选删除',exact:true}).click();
        const confirm = p.getByRole('dialog').filter({has:p.locator('.confirm-content')});
        await confirm.getByRole('button', { name: /^取\s*消$/ }).click();
        assert.equal(await ui.client.db(ui.db).collection<TestDocument>(ui.coll).countDocuments(), 237);
        await p.getByRole('button',{name:'更多文档操作'}).click();
        await p.getByRole('menuitem',{name:'按筛选删除',exact:true}).click();
        await ui.confirm();
        assert.equal(await ui.client.db(ui.db).collection<TestDocument>(ui.coll).countDocuments(), 236);
        await p.getByRole('tab', { name: '聚合管道', exact: true }).click();
        await ui.edit('原生聚合阶段数组', '[{"$group":{"_id":null,"total":{"$sum":1}}}]');
        const response = await ui.response(() => p.getByRole('button', { name: '运行查询', exact: false }).click(), r => r.url().endsWith('/execute') && r.status() === 200);
        const result = await (await response).json();
        assert.equal(result.result.documents[0].total.$numberInt, '236');
        await p.locator('.dq-result-info').filter({hasText:'已加载 1 条'}).waitFor();
        await p.getByRole('button',{name:'文档操作',exact:true}).first().click();
        assert(await rowMenu.getByRole('menuitem', { name: /^编\s*辑$/ }).isDisabled());
        assert(await rowMenu.getByRole('menuitem', { name: /^删\s*除$/ }).isDisabled());
        await p.locator('.dq-result-info').click();
        await p.getByRole('tab', { name: '条件查询', exact: true }).click();
        await p.getByRole('button',{name:'文档操作',exact:true}).first().click();
        assert(await rowMenu.getByRole('menuitem', { name: /^编\s*辑$/ }).isDisabled());
        assert(await rowMenu.getByRole('menuitem', { name: /^删\s*除$/ }).isDisabled());
        await p.locator('.dq-result-info').click();
        await p.getByRole('tab', { name: '聚合管道', exact: true }).click();
        const explain = await ui.response(() => p.getByRole('button', { name: '查看执行计划', exact: false }).click(), r => r.url().endsWith('/execute') && r.status() === 200);
        assert.equal((await explain).status(), 200);
        const dialog = p.getByRole('dialog',{name:'执行计划'});
        await dialog.locator('.ant-modal-close').click(); await dialog.waitFor({state:'hidden'});
    });
    await check("编辑器状态、无效输入与页面切换", async () => {
        const p = ui.page;
        await p.getByRole('tab', { name: '条件查询', exact: false }).click();
        await ui.edit('筛选条件', '{"_id":1}');
        const editor = p.getByRole('group', { name: '筛选条件', exact: true });
        const id = await editor.locator('.monaco-editor').getAttribute('data-editor-instance');
        const about = await openSettings(p);
        await p.keyboard.press('Escape');
        await about.waitFor({ state: 'hidden' });
        assert.equal(await editor.locator('.monaco-editor').getAttribute('data-editor-instance'), id);
        await p.getByRole('button', { name: '展开编辑 筛选条件', exact: false }).click();
        await p.getByRole('dialog', { name: '筛选条件', exact: true }).waitFor();
        await p.keyboard.press('Escape');
        await p.getByRole('dialog', { name: '筛选条件', exact: true }).waitFor({ state: 'hidden' });
        await ui.nav('索引管理', 'indexes');
        await ui.nav('文档工作台', 'documents');
        assert.equal(await editor.locator('.monaco-editor').getAttribute('data-editor-instance'), id);
        await p.getByRole('button', { name: '运行查询', exact: false }).click();
        await p.locator('.dq-result-info').filter({hasText:'已加载 1 条'}).waitFor();
        await ui.edit('筛选条件', '{invalid');
        await p.getByRole('button', { name: '运行查询', exact: false }).click();
        await p.getByRole('alert').filter({ hasText: '格式无效' }).waitFor();
        await ui.edit('筛选条件', '{}');
    });
    await check("索引创建、隐藏、统计与删除", async () => {
        const p = ui.page;
        await ui.nav('索引管理', 'indexes');
        await p.getByRole('button', { name: '创建索引', exact: false }).click();
        const d = p.getByRole('dialog', { name: '创建索引', exact: true });
        await d.getByLabel('索引名称', { exact: true }).fill('title_1');
        await ui.edit('索引键（支持复合、文本、地理位置、哈希等原生类型）', '{"title":1}', d);
        await d.getByRole('button', { name: /^创\s*建$/ }).click();
        await ui.confirm();
        await d.waitFor({ state: 'hidden' });
        assert((await ui.client.db(ui.db).collection<TestDocument>(ui.coll).indexes()).some(x => x.name === 'title_1'));
        const row = p.getByRole('row').filter({ has: p.getByRole('cell', { name: 'title_1', exact: true }) });
        await row.waitFor();
        await row.getByRole('button', { name: /^隐\s*藏$/ }).click();
        await ui.confirm();
        assert.equal((await ui.client.db(ui.db).collection<TestDocument>(ui.coll).indexes()).find(x => x.name === 'title_1')!.hidden, true);
        const stats = await ui.response(() => p.getByRole('button', { name: '索引使用统计', exact: true }).click(), r => r.url().endsWith('/execute') && r.status() === 200);
        assert.equal((await stats).status(), 200);
        await row.getByRole('button', { name: /^显\s*示$/ }).waitFor();
        await row.getByRole('button', { name: /^删\s*除$/ }).click();
        await ui.confirm();
        assert(!(await ui.client.db(ui.db).collection<TestDocument>(ui.coll).indexes()).some(x => x.name === 'title_1'));
        await p.screenshot({ path: path.join(ui.fixture.folder, '04-index-operation.png'), fullPage: true });
    });
    await check("GridFS 上传、下载逐字节核对与删除", async () => {
        const p = ui.page;
        await ui.nav('GridFS 文件', 'gridfs');
        await p.locator('[data-workspace-page="gridfs"]:not([hidden]) input[type="file"]:enabled').waitFor({state:'attached'});
        const bytes = Buffer.from('真实页面文件往返\n'.repeat(8192));
        const uploaded = await ui.response(async () => { await p.locator('[data-workspace-page="gridfs"]:not([hidden]) input[type="file"]').setInputFiles({ name: '实际 文件.txt', mimeType: 'text/plain', buffer: bytes }); await p.getByRole('dialog',{name:'上传文件'}).getByRole('button',{name:'上传文件'}).click(); }, r => r.url().includes('/gridfs?') && r.request().method() === 'POST');
        assert.equal((await uploaded).status(), 200);
        const row = p.getByRole('row').filter({ hasText: '实际 文件.txt' });
        await row.waitFor();
        const downloadPath = path.join(ui.fixture.folder, 'gridfs-roundtrip.txt');
        await ui.saveDownload(() => row.getByRole('link', { name: '下载', exact: true }).click(), downloadPath);
        assert.deepEqual(fs.readFileSync(downloadPath), bytes);
        assert.equal(await ui.client.db(ui.db).collection<TestDocument>('fs.files').countDocuments({ filename: '实际 文件.txt' }), 1);
        await row.getByRole('button', { name: /^删\s*除$/ }).click();
        const d = p.getByRole('dialog', { name: '删除文件', exact: true });
        await d.locator('input').fill('实际 文件.txt');
        const deleted = await ui.response(() => d.getByRole('button', { name: '删除文件' }).click(), r => r.url().includes('/gridfs/') && r.request().method() === 'DELETE');
        assert.equal((await deleted).status(), 200);
        await row.waitFor({ state: 'hidden' });
        assert.equal(await ui.client.db(ui.db).collection<TestDocument>('fs.files').countDocuments(), 0);
        await p.screenshot({ path: path.join(ui.fixture.folder, '05-gridfs.png'), fullPage: true });
    });
    await check("用途分组创建与核对", async () => {
        const p = ui.page;
        await ui.nav('用户与角色', 'principals');
        await p.getByRole('tab', { name: '用途分组', exact: true }).click();
        await p.getByRole('button', { name: '创建分组', exact: true }).click();
        await p.getByRole('textbox', { name: '角色名称', exact: true }).fill('journey_readers');
        await p.getByRole('textbox', { name: '分组显示名称', exact: true }).fill('页面验收组');
        await p.getByRole('textbox', { name: '分组用途说明', exact: true }).fill('通过实际界面创建');
        await p.getByRole('button', { name: '预览变更', exact: true }).click();
        const d = p.getByRole('dialog', { name: '确认创建分组', exact: true });
        await d.waitFor();
        assert.equal(await d.locator('.confirm-target').count(),0);
        await d.getByRole('button', { name: '确认创建分组', exact: true }).click();
        await p.getByRole('alert').filter({ hasText: '分组已创建' }).waitFor();
        console.log('Group result shown in UI');
        await p.getByRole('dialog', { name: '分组操作结果', exact: true }).getByRole('button', { name: '关闭' }).click();
        await p.getByRole('row').filter({ hasText: '页面验收组' }).waitFor();
    });
    await check("MongoDB 账号创建、分组与真实账号认证", async () => {
        const p = ui.page;
        await p.getByRole('tab', { name: '数据库用户', exact: true }).click();
        await p.getByRole('button', { name: '创建用户', exact: true }).click();
        const d = p.getByRole('dialog', { name: '创建用户', exact: true });
        await d.getByRole('textbox', { name: '用户名', exact: true }).fill('journey_user');
        await d.getByLabel('新密码', { exact: true }).fill(ui.password);
        await d.getByRole('combobox', { name: '选择角色', exact: true }).fill('readWrite');
        await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content').filter({ hasText: 'readWrite' }).first().click();
        await d.getByRole('button', { name: '添加角色', exact: true }).click();
        await d.getByRole('combobox', { name: '初始用途分组', exact: true }).click();
        await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').getByText('页面验收组 · admin / journey_readers', { exact: true }).click();
        await d.getByRole('textbox', { name: '账号备注', exact: true }).fill('页面创建的验收账号');
        await d.getByRole('button', { name: '预览变更', exact: true }).click();
        await p.getByRole('textbox', { name: '确认用户名', exact: true }).fill('journey_user');
        await p.getByRole('button', { name: '创建账号', exact: true }).last().click();
        await p.getByRole('dialog', { name: '操作结果', exact: true }).getByRole('alert').filter({ hasText: '已执行，核对一致' }).waitFor();
        const user = (await ui.client.db(ui.db).command({ usersInfo: 'journey_user' })).users[0];
        assert.equal(user.db, ui.db);
        assert(user.roles.some((r: Document) => r.role === 'readWrite' && r.db === ui.db));
        assert(user.roles.some((r: Document) => r.db === 'admin' && r.role === 'journey_readers'));
        assert.deepEqual(user.customData, { description: '页面创建的验收账号' });
        const copies = await captureCopies(p, service.desktop?.application);
        try {
            const result = p.getByRole('dialog', { name: '操作结果', exact: true });
            await result.getByRole('button', { name: '复制完整 URI（含密码）', exact: true }).click();
            await p.getByText('完整 URI 已复制，包含登录密码，请妥善保管', { exact:true }).waitFor();
            const [text, extra] = await copies.take();
            assert(text && !extra);
            const c = new MongoClient(text);
            try {
                await c.connect();
                assert.equal(c.options.credentials?.source, ui.db);
                assert.equal(c.db().databaseName, ui.db);
                assert.equal(await c.db().collection<TestDocument>(ui.coll).countDocuments(), 236);
            } finally { await c.close(); }
            await result.getByRole('button', { name: '关闭', exact: true }).click();
            await result.waitFor({ state: 'hidden' });
            const row = p.getByRole('row').filter({ has: p.getByText('journey_user', { exact:true }) });
            await row.getByRole('button', { name:'复制 URI', exact:true }).click();
            const modal = p.getByRole('dialog', { name:'复制连接 URI', exact:true });
            const copy = modal.getByRole('button', { name:'复制完整 URI', exact:true });
            await copy.waitFor();
            assert(await copy.isDisabled());
            await modal.getByRole('button', { name:'复制模板', exact:true }).click();
            await p.getByText('URI 模板已复制，请替换密码占位符', { exact:true }).waitFor();
            const [template] = await copies.take();
            assert(template.includes('journey_user:<password>@') && !template.includes(ui.password));
            await modal.getByRole('button', { name:/取\s*消/ }).click();
            await modal.waitFor({state:'hidden'});
        } finally {
            await copies.close();
        }
        await p.screenshot({ path: path.join(ui.fixture.folder, '06-principal-created.png'), fullPage: true });
        await p.getByRole('dialog', { name: '操作结果', exact: true }).waitFor({ state: 'hidden' });
    });
    await check("自定义角色创建、继承角色与删除", async () => {
        const p = ui.page;
        await p.getByRole('tab', { name: '数据库角色', exact: true }).click();
        await p.getByRole('button', { name: '创建角色', exact: true }).click();
        let d = p.getByRole('dialog', { name: '创建角色', exact: true });
        await d.getByRole('textbox', { name: '角色名', exact: true }).fill('journey_role');
        await d.getByRole('combobox', { name: '选择角色', exact: true }).fill('read');
        await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content').filter({ hasText: '/ read ·' }).click();
        await d.getByRole('button', { name: '添加角色', exact: true }).click();
        await d.getByRole('button', { name: '预览变更', exact: true }).click();
        await p.getByRole('textbox', { name: '确认角色名称', exact: true }).fill('journey_role');
        await p.getByRole('button', { name: '创建角色', exact: true }).last().click();
        await p.getByRole('dialog', { name: '操作结果', exact: true }).getByRole('alert').filter({ hasText: '已执行，核对一致' }).waitFor();
        const role = (await ui.client.db(ui.db).command({ rolesInfo: 'journey_role' })).roles[0];
        assert.equal(role.role, 'journey_role');
        assert.equal(role.roles[0].role, 'read');
        assert.equal(role.roles[0].db, ui.db);
        d = p.getByRole('dialog', { name: '操作结果', exact: true });
        await d.getByRole('button', { name: '关闭', exact: true }).click();
        await d.waitFor({ state: 'hidden' });
        const row = p.getByRole('row').filter({ hasText: 'journey_role' });
        await row.getByRole('button', { name: '管理角色', exact: false }).click();
        await p.getByRole('menuitem', { name: '删除角色', exact: true }).click();
        const deletion = p.getByRole('dialog', { name: '删除角色', exact: true });
        await deletion.getByRole('button', { name: '预览变更', exact: true }).click();
        await p.getByRole('textbox', { name: '确认角色名称', exact: true }).fill('journey_role');
        await p.getByRole('button', { name: '删除角色', exact: true }).last().click();
        await p.getByRole('dialog', { name: '操作结果', exact: true }).getByRole('alert').filter({ hasText: '已执行，核对一致' }).waitFor();
        assert.equal((await ui.client.db(ui.db).command({ rolesInfo: 'journey_role' })).roles.length, 0);
        const result = p.getByRole('dialog', { name: '操作结果', exact: true });
        await result.getByRole('button', { name: '关闭', exact: true }).click();
        await result.waitFor({ state: 'hidden' });
    });
    await check("工具成员创建、只读授权与撤销", async () => {
        const p = ui.page;
        await ui.nav('团队与授权');
        await p.getByRole('button', { name: '添加成员', exact: true }).click();
        const d = p.getByRole('dialog', { name: '添加后台成员', exact: true });
        await d.getByLabel('用户名', { exact: true }).fill('journey-reader');
        await d.getByLabel('密码', { exact: true }).fill(ui.password);
        await d.getByRole('button', { name: /^保\s*存$/ }).click();
        await d.waitFor({ state: 'hidden' });
        await p.getByRole('row').filter({ hasText: 'journey-reader' }).waitFor();
        await p.getByRole('tab', { name: '连接授权', exact: true }).click();
        const area = p.getByRole('tabpanel', { name: '连接授权', exact: true });
        await area.locator('.ant-select').nth(1).locator('.ant-select-selector').click();
        await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').getByText('journey-reader', { exact: true }).click();
        await area.getByRole('button', { name: '保存授权', exact: true }).click();
        await p.locator('.ant-modal-confirm').getByRole('button',{name:'保存授权'}).click();
        await area.getByRole('row').filter({ hasText: 'journey-reader' }).waitFor();
        const r = await ui.browser.newPage({ viewport: { width: 1440, height: 1000 } });
        r.setDefaultTimeout(15000);
        ui.monitor(r);
        await r.goto(ui.url);
        await r.getByRole('heading', { name: '登录管理工作台' }).waitFor();
        await r.getByLabel('用户名', { exact: true }).fill('journey-reader');
        await r.getByLabel('密码', { exact: true }).fill(ui.password);
        await r.getByRole('button', { name: /^登\s*录$/ }).click();
        await r.getByRole('menuitem', { name: '文档工作台', exact: false }).click();
        for (const [id, value] of [['resource-database', ui.db], ['resource-collection', ui.coll]]) {
            await r.locator('.ant-select').filter({ has: r.locator('#' + id) }).locator('.ant-select-selector').click();
            await r.locator('#' + id).fill(value);
            await r.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').getByText(value, { exact: true }).last().click();
        }
        await r.getByRole('button', { name: '运行查询', exact: false }).click();
        await r.locator('.dq-result-info').filter({hasText:'已加载 100 条'}).waitFor();
        assert(await r.getByRole('button', { name: '新增文档', exact: false }).isDisabled());
        await r.getByRole('button',{name:'更多文档操作'}).click();
        assert(await r.getByRole('menuitem', { name: '按筛选删除', exact: true }).isDisabled());
        await r.locator('.dq-result-info').click();
        assert.equal(await r.getByRole('menuitem', { name: '团队与授权', exact: false }).count(), 0);
        const about = await openSettings(r);
        await about.locator('.ant-modal-close').click();
        await about.waitFor({ state: 'hidden' });
        assert(await r.locator('.dq-result-info').filter({hasText:'已加载 100 条'}).isVisible());
        await r.screenshot({ path: path.join(ui.fixture.folder, '08-reader-permissions.png'), fullPage: true });
        await area.getByRole('row').filter({ hasText: 'journey-reader' }).getByRole('button', { name: /^撤\s*销$/ }).click();
        await p.locator('.ant-modal-confirm').getByRole('button',{name:'撤销授权'}).click();
        await area.getByRole('row').filter({ hasText: 'journey-reader' }).waitFor({ state: 'hidden' });
        await r.reload();
        await r.getByRole('heading', { name: '从一个 MongoDB 连接开始' }).waitFor();
        await r.close();
    });
    await check("成员停用、改密、管理员保护与审计", async () => {
        const p = ui.page;
        await p.getByRole('tab', { name: '后台成员', exact: true }).click();
        let row = p.getByRole('row').filter({ hasText: 'journey-reader' });
        await row.getByRole('button', { name: '编辑 / 重置密码', exact: true }).click();
        let d = p.getByRole('dialog', { name: '编辑后台成员', exact: true });
        await d.getByRole('switch', { name: '禁用此成员', exact: true }).check();
        await d.getByRole('button', { name: /^保\s*存$/ }).click();
        const changed = await ui.response(() => p.locator('.ant-modal-confirm').getByRole('button',{name:'禁用成员'}).click(), r => r.url().includes('/api/members/') && r.request().method() === 'PUT');
        assert.equal((await changed).status(), 200);
        await d.waitFor({ state: 'hidden' });
        await row.getByRole('cell', { name: '已禁用', exact: true }).waitFor();
        await row.getByRole('button', { name: '编辑 / 重置密码', exact: true }).click();
        d = p.getByRole('dialog', { name: '编辑后台成员', exact: true });
        await d.getByRole('switch', { name: '禁用此成员', exact: true }).uncheck();
        ui.readerPassword = 'New-' + ui.password;
        await d.getByLabel('新密码（留空不修改）', { exact: true }).fill(ui.readerPassword);
        await d.getByRole('button', { name: /^保\s*存$/ }).click();
        await p.getByRole('textbox',{name:'确认用户名'}).fill('journey-reader');
        await p.locator('.ant-modal-confirm').getByRole('button',{name:'保存成员变更'}).click();
        await d.waitFor({ state: 'hidden' });
        const r = await ui.browser.newPage();
        ui.monitor(r);
        await r.goto(ui.url);
        await r.getByLabel('用户名', { exact: true }).fill('journey-reader');
        await r.getByLabel('密码', { exact: true }).fill(ui.readerPassword);
        await r.getByRole('button', { name: /^登\s*录$/ }).click();
        await r.getByRole('heading', { name: '从一个 MongoDB 连接开始' }).waitFor();
        await r.close();
        await p.getByRole('row').filter({ hasText: 'journey-admin' }).getByRole('button', { name: '编辑 / 重置密码', exact: true }).click();
        d = p.getByRole('dialog', { name: '编辑后台成员', exact: true });
        await d.getByRole('switch', { name: '禁用此成员', exact: true }).check();
        await d.getByRole('button', { name: /^保\s*存$/ }).click();
        await p.locator('.ant-modal-confirm').getByRole('button',{name:'禁用成员'}).click();
        await d.getByRole('alert').filter({ hasText: '必须保留至少一个有效管理员' }).waitFor();
        await d.getByRole('button', { name: /^取\s*消$/ }).click();
        await d.waitFor({ state: 'hidden' });
        await ui.nav('操作审计');
        await p.getByRole('cell').filter({ has: p.getByText('member.update', { exact: true }) }).first().waitFor();
        await p.screenshot({ path: path.join(ui.fixture.folder, '10-audit.png'), fullPage: true });
    });
    await check("创建禁用成员并拒绝登录", async () => {
        const p = ui.page;
        await ui.nav('团队与授权');
        await p.getByRole('button', { name: '添加成员', exact: true }).click();
        const d = p.getByRole('dialog', { name: '添加后台成员', exact: true });
        await d.getByLabel('用户名', { exact: true }).fill('journey-disabled');
        await d.getByLabel('密码', { exact: true }).fill(ui.password);
        await d.getByRole('switch', { name: '禁用此成员', exact: true }).check();
        await d.getByRole('button', { name: /保\s*存$/ }).click();
        await d.waitFor({ state: 'hidden' });
        await p.getByRole('row').filter({ hasText: 'journey-disabled' }).getByText('已禁用', { exact: true }).waitFor();
        const r = await ui.browser.newPage();
        ui.monitor(r);
        await ui.login(r, 'journey-disabled', ui.password);
        await r.getByRole('alert').filter({ hasText: '用户名或密码不正确' }).waitFor();
        await r.close();
    });
    await check("工具导出、产物下载与完成状态自动同步", async () => {
        const p = ui.page;
        await ui.nav('官方工具与任务', 'tools');
        await ui.chooseTool('mongoexport');
        await ui.toolForm.locator('.field-pair input').nth(0).fill(ui.db);
        await ui.toolForm.locator('.field-pair input').nth(1).fill(ui.coll);
        const detail = await ui.startTool('mongoexport');
        ui.exportPath = path.join(directory, 'export.json');
        await ui.saveDownload(() => detail.getByRole('link', { name: 'export.json', exact: true }).click(), ui.exportPath);
        assert.equal(fs.readFileSync(ui.exportPath, 'utf8').trim().split('\n').length, 236);
    });
    await check("工具导入、备份和恢复到新数据库", async () => {
        const p = ui.page;
        await ui.chooseTool('mongoimport');
        await ui.toolForm.locator('.field-pair input').nth(0).fill('journey_imported');
        await ui.toolForm.locator('.field-pair input').nth(1).fill(ui.coll);
        const upload = await ui.response(() => ui.toolForm.locator('input[type="file"]').setInputFiles(ui.exportPath), r => r.url().endsWith('/files') && r.request().method() === 'POST');
        assert.equal((await upload).status(), 200);
        await ui.startTool('mongoimport');
        assert.equal(await ui.client.db('journey_imported').collection<TestDocument>(ui.coll).countDocuments(), 236);
        await ui.chooseTool('mongodump');
        await ui.toolForm.locator('.field-pair input').nth(0).fill(ui.db);
        await ui.toolForm.locator('.field-pair input').nth(1).fill(ui.coll);
        const backup = await ui.startTool('mongodump');
        await backup.getByRole('link', { name: 'backup.archive', exact: true }).waitFor();
        ui.archivePath = path.join(ui.fixture.folder, 'backup.archive');
        await ui.saveDownload(() => backup.getByRole('link', { name: 'backup.archive', exact: true }).click(), ui.archivePath);
        assert(fs.statSync(ui.archivePath).size > 0);
        await ui.chooseTool('mongorestore');
        await ui.toolForm.locator('.field-pair input').nth(0).fill('');
        await ui.toolForm.locator('.field-pair input').nth(1).fill('');
        await ui.edit('工具参数（JSON；原生命令行选项放在 native_options 对象中）', JSON.stringify({ ns_from: ui.db + '.' + ui.coll, ns_to: 'journey_restored.' + ui.coll }));
        await ui.toolForm.locator('.ant-select').filter({ hasText: '选择当前连接已有的输入文件 / 备份归档' }).locator('.ant-select-selector').click();
        await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content').filter({ hasText: 'backup.archive' }).last().click();
        await ui.startTool('mongorestore');
        assert.equal(await ui.client.db('journey_restored').collection<TestDocument>(ui.coll).countDocuments(), 236);
        assert.equal((await ui.client.db('journey_restored').collection<TestDocument>(ui.coll).findOne({ _id: 0 }))!.long.toString(), '9223372036854775806');
    });
    await check("工具任务取消、状态同步与日志下载", async () => {
        const p = ui.page;
        await ui.chooseTool('mongostat');
        const detail = await ui.submitTool('mongostat');
        await detail.locator('.ant-descriptions .ant-tag[data-state="running"]').waitFor();
        await detail.getByRole('button', { name: '取消任务', exact: true }).click();
        await ui.terminalTool('cancelled');
        await ui.saveDownload(() => detail.getByRole('link', { name: 'execution.log', exact: true }).click(), path.join(directory, 'cancel-execution.log'));
    });
    await check("副本集连接切换与数据库集合创建", async () => {
        const p = ui.page;
        await ui.nav('连接管理');
        await p.getByRole('button', { name: '新建连接', exact: false }).click();
        await p.getByLabel('连接名称', { exact: true }).fill('实际流程 · 副本集');
        await p.getByLabel('MongoDB URI', { exact: true }).fill(ui.fixture.replica);
        const [saved] = await Promise.all([p.waitForResponse(r => r.url().endsWith('/api/connections') && r.request().method() === 'POST'), p.getByRole('button', { name: '保存并进入工作台', exact: false }).click()]);
        ui.replicaConnectionId = (await saved.json()).id;
        await p.getByRole('dialog', { name: '新建 MongoDB 连接' }).waitFor({ state: 'hidden' });
        await p.locator('[data-workspace-page="overview"]:visible').waitFor();
        await p.waitForFunction(() => document.querySelector('.workspace-title')?.textContent === '实际流程 · 副本集');
        ui.connectionName = '实际流程 · 副本集';
        await ui.nav('数据库与集合', 'databases');
        await p.getByRole('button', { name: '创建数据库 / 集合' }).click();
        const create = p.getByRole('dialog', { name: '创建数据库 / 集合', exact: true });
        await create.getByLabel('数据库名称', { exact: true }).fill('journey_replica');
        await create.getByLabel('集合名称', { exact: true }).fill('documents');
        await create.getByRole('button', { name: /^执\s*行$/ }).click();
        await ui.confirm();
        await create.waitFor({ state: 'hidden' });
        await ui.selectResource('resource-database', 'journey_replica');
        await ui.selectResource('resource-collection', 'documents');
    });
    await check("副本集事务回滚与提交", async () => {
        const p = ui.page;
        await ui.nav('会话与订阅', 'sessions');
        for (const [label, action, id] of [['回滚事务', 'abort', 1], ['提交事务', 'commit', 2]] as const) {
            await ui.createContext('启动事务');
            await ui.edit('上下文命令', JSON.stringify({ insert: 'documents', documents: [{ _id: id, title: label }] }));
            await ui.sessionPane.getByRole('button', { name: /执\s*行$/ }).click();
            await ui.confirm();
            assert.equal(await ui.replica.db('journey_replica').collection<TestDocument>('documents').countDocuments({ _id: id }), 0);
            const about = await openSettings(p);
            await p.keyboard.press('Escape');
            await about.waitFor({ state: 'hidden' });
            await ui.contextAction(label, action);
            assert.equal(await ui.replica.db('journey_replica').collection<TestDocument>('documents').countDocuments({ _id: id }), id === 2 ? 1 : 0);
        }
    });
    await check("会话刷新、Change Stream 跨页与资源切换保留", async () => {
        const p = ui.page;
        await ui.createContext('创建会话');
        await ui.contextAction('刷新会话', 'refresh');
        await ui.contextAction('关闭上下文', 'close');
        const id = await ui.createContext('订阅 Change Stream');
        await ui.replica.db('journey_replica').collection<TestDocument>('documents').insertOne({ _id: 3, title: '变更订阅事件' });
        const event = await ui.contextAction('读取下一批', 'next');
        assert(event.result.documents.some((doc: Document) => doc.fullDocument?.title === '变更订阅事件'));
        await ui.nav('集群与诊断', 'cluster');
        const live = await p.evaluate(async cid => (await (await fetch('/api/connections/'+cid+'/contexts')).json()).contexts, ui.replicaConnectionId);
        assert(live.some((row:{id:string})=>row.id===id));
        await ui.selectResource('resource-database','admin');
        await ui.selectResource('resource-database','journey_replica');
        await ui.nav('会话与订阅','sessions');
        await ui.sessionPane.getByRole('button',{name:/^选\s*择$/}).last().click();
        await ui.replica.db('journey_replica').collection<TestDocument>('documents').insertOne({_id:4,title:'跨页订阅'});
        const after = await ui.contextAction('读取下一批','next');
        assert(after.result.documents.some((doc:Document)=>doc.fullDocument?.title==='跨页订阅'));
        await ui.contextAction('关闭上下文','close');
        await ui.nav('集群与诊断','cluster');
    });
    await check("集群诊断执行与命令目录查询", async () => {
        const p = ui.page;
        const cluster = p.locator('[data-workspace-page="cluster"]:not([hidden])');
        await ui.response(() => p.getByRole('button', { name: '执行 副本集状态', exact: false }).click(), response => response.url().endsWith('/execute'));
        await cluster.getByRole('group', { name: '执行结果', exact: true }).waitFor();
        assert.equal((await ui.readResult(cluster)).set, 'journey');
        await p.getByRole('tab', { name: '运行诊断', exact: true }).click();
        await ui.response(() => p.getByRole('button', { name: '执行 服务器状态', exact: false }).click(), response => response.url().endsWith('/execute'));
        await cluster.getByRole('group', { name: '执行结果', exact: true }).waitFor();
        assert.match(path.basename(String((await ui.readResult(cluster)).process)).toLowerCase(), /^mongod(?:\.exe)?$/);
        await ui.nav('命令目录', 'catalog');
        await p.getByRole('textbox', { name: '搜索命令', exact: true }).fill('ping');
        await p.locator('[data-command="ping"]').click();
        await ui.response(() => p.getByRole('button', { name: '执行命令', exact: false }).click(), response => response.url().endsWith('/execute'));
        const catalog = p.locator('[data-workspace-page="catalog"]:not([hidden])');
        await catalog.getByRole('group', { name: '执行结果', exact: true }).waitFor();
        const result = await ui.readResult(catalog);
        assert.equal(Number(result.ok.$numberDouble ?? result.ok.$numberInt), 1);
    });
    await check("连接编辑保留凭据与只读保护", async () => {
        const p = ui.page;
        await ui.switchConnection('实际流程 · 单机');
        await ui.nav('连接管理');
        const row = p.getByRole('row').filter({ hasText: ui.connectionName });
        await row.getByRole('button', { name: '编辑连接', exact: true }).click();
        const d = p.getByRole('dialog', { name: '编辑连接', exact: true });
        assert.equal(await d.getByLabel('MongoDB URI（留空保留原凭据）', { exact: true }).inputValue(), '');
        await d.getByRole('switch', { name: '只读保护', exact: true }).check();
        await d.getByRole('button', { name: '仅保存', exact: true }).click();
        const enableProtection = p.locator('.ant-modal-confirm:visible').filter({hasText:'开启只读保护'});
        await enableProtection.getByText(/所有登录的会话与订阅.*回滚未提交事务/).waitFor();
        await enableProtection.getByRole('button',{name:'保存连接',exact:true}).click();
        await d.waitFor({ state: 'hidden' });
        await row.getByText('只读保护',{exact:true}).waitFor();
        const [tested] = await Promise.all([p.waitForResponse(r => r.url().endsWith('/test')), row.getByRole('button', { name: /测试/ }).click()]);
        assert.equal(tested.status(), 200);
        await ui.nav('文档工作台', 'documents');
        await ui.selectResource('resource-database', ui.db);
        await ui.selectResource('resource-collection', ui.coll);
        assert(await p.getByRole('button', { name: '新增文档', exact: false }).isDisabled());
        await ui.nav('连接管理');
        await row.getByRole('button', { name: '编辑连接', exact: true }).click();
        await d.getByRole('switch', { name: '只读保护', exact: true }).uncheck();
        await d.getByRole('button', { name: '仅保存', exact: true }).click();
        const disableProtection = p.locator('.ant-modal-confirm').filter({hasText:'关闭只读保护'});
        assert.equal(await disableProtection.locator('.confirm-target').count(),0);
        await disableProtection.getByRole('button',{name:'保存连接'}).click();
        await d.waitFor({ state: 'hidden' });
        await row.getByText('只读保护',{exact:true}).waitFor({state:'hidden'});
    });
    await check("服务重启后的账号、连接和分组持久化", async () => {
        if (service.desktop) await ui.page.bringToFront();
        await service.close();
        await service.start();
        if (service.desktop) {
            page = service.desktop.page!;
            ui.attach(page, service.url);
        } else await ui.page.reload();
        await ui.page.getByRole('button', { name: 'journey-admin', exact: false }).waitFor();
        await ui.nav('连接管理');
        await ui.page.getByRole('row').filter({ hasText: '实际流程 · 单机' }).waitFor();
        await ui.page.getByRole('row').filter({ hasText: '实际流程 · 副本集' }).waitFor();
        await ui.nav('用户与角色', 'principals');
        // BUG-023: let usersInfo finish while the original collection GET is still pending.
        const p = ui.page;
        const url = service.url + '/api/connections/' + ui.connectionId + '/databases/' + ui.db + '/collections?names_only=true';
        let release!: () => void, requests = 0;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const hold = async (route: Route) => { requests++; await gate; await route.continue(); };
        await p.route(url, hold);
        try {
            const [request, users] = await Promise.all([
                p.waitForRequest(url),
                p.waitForResponse(r => r.url().endsWith('/execute') && r.request().postDataJSON()?.database === ui.db
                    && r.request().postDataJSON()?.command?.usersInfo === 1),
                ui.selectResource('resource-database', ui.db),
            ]);
            assert.equal(users.status(), 200);
            await users.finished();
            await p.getByRole('tab', { name: '用途分组', exact: true }).click();
            await p.getByRole('row').filter({ hasText: '页面验收组' }).waitFor();
            const listed = p.waitForResponse(r => r.request() === request);
            release();
            assert((await (await listed).json()).collections.some((entry: {name: string}) => entry.name === ui.coll));
            assert.equal(requests, 1);
        } finally { release(); await p.unroute(url, hold); }
    });
    await check("较小桌面视口导航与退出登录", async () => {
        const p = ui.page;
        await p.setViewportSize({ width: 1100, height: 800 });
        await ui.nav('文档工作台', 'documents');
        assert.equal(await p.locator('#resource-database').inputValue(), ui.db);
        await ui.selectResource('resource-collection', ui.coll);
        const query = await ui.response(() => p.getByRole('button', { name: '运行查询', exact: false }).click(),
            r => r.url().endsWith('/execute') && r.request().postDataJSON()?.command?.find === ui.coll);
        assert.equal(query.request().postDataJSON().database, ui.db);
        await p.locator('.dq-result-info').filter({hasText:'已加载 100 条'}).waitFor();
        await p.getByRole('button', { name: 'journey-admin', exact: false }).click();
        await p.getByRole('menuitem', { name: '退出登录', exact: false }).click();
        const exit = p.getByRole('dialog',{name:'退出当前登录？'});
        if(await exit.waitFor({state:'visible',timeout:2000}).then(()=>true,()=>false))
            await exit.getByRole('button',{name:'退出登录',exact:true}).click();
        await p.getByRole('heading', { name: '登录管理工作台' }).waitFor();
        await Promise.all(ui.responses);
        assert.deepEqual(ui.apiErrors, []);
        assert.deepEqual(ui.pageErrors, []);
    });
}
catch (error) {
    process.exitCode = 1;
    console.error(error);
    await page?.screenshot({ path: path.join(directory, "failure.png"), fullPage: true }).catch(() => { });
}
finally {
    await browser?.close();
    await service.close().catch(error => { process.exitCode = 1; console.error(error); });
    await fixtures.close();
    await Promise.all(journey?.responses ?? []);
    const errors = { page: journey?.pageErrors ?? [], api: journey?.apiErrors ?? [] };
    if (errors.page.length || errors.api.length)
        process.exitCode = 1;
    fs.writeFileSync(path.join(directory, "browser-results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "passed", environment: process.platform + "-" + process.arch, node: process.version, browser: service.desktop ? "Electron desktop" : "Chromium/Edge headless", executable: process.env.DESKTOP_EXECUTABLE, records, errors, service_log: service.logs }, null, 2));
    console.log("验收记录：" + directory);
}
