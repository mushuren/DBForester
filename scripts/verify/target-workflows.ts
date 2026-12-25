import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { directories, Fixtures, Service, HttpClient, createConnection, execute, port, root } from './harness.js';
import { BrowserJourney } from './browser-journey.js';

const folder=path.join(root,'artifacts/target-workflows',String(Date.now()));
const binaries=await directories(), fixtures=new Fixtures(path.join(folder,'mongo'),binaries.mongo);
const service=new Service(path.join(folder,'instance'),binaries.tools,await port());
let browser:Pick<Browser,'newPage'|'close'>|undefined, page:Page|undefined;
const checks:string[]=[];
function passed(name:string){checks.push(name);console.log('PASS '+name);}
try {
  const mongo=await fixtures.standalone();
  const books=mongo.client.db('library').collection<{_id:number;[key:string]:unknown}>('books');
  await books.insertMany([1,2,3].map(_id=>({_id,title:'Book '+_id,stock:8})));
  await service.start();
  const api=new HttpClient(service.url), setup=await service.setup(api);
  const cid=await createConnection(api,mongo.uri,'编辑验收');
  await createConnection(api,'mongodb://127.0.0.1:'+(await port())+'/?serverSelectionTimeoutMS=700','不可达');
  browser=service.desktop ? service.desktop.browser() : await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});
  page=service.desktop?service.desktop.page!:await browser.newPage({viewport:{width:1480,height:940}});
  const p=page;
  const ui=new BrowserJourney(browser,p,service.url,mongo.client,mongo.client,{folder,standalone:mongo.uri,replica:mongo.uri});
  await p.goto(service.url);
  await p.getByLabel('用户名',{exact:true}).fill('acceptance-admin');
  await p.getByLabel('密码',{exact:true}).fill(setup.password);
  await p.getByRole('button',{name:/^登\s*录$/}).click();
  await p.getByRole('menuitem',{name:/文档工作台/}).waitFor();
  await ui.selectResource('resource-database','library');
  await ui.selectResource('resource-collection','books');
  await ui.nav('文档工作台','documents');
  const panel=p.locator('.dq-panel:visible');
  await panel.getByRole('tab',{name:'聚合管道',exact:true}).click();
  await ui.edit('原生聚合阶段数组','[{"$out":"archive"}]');
  const pending=p.locator('.pending-edits-trigger');
  await pending.getByText(/待处理 1 项/).waitFor();
  await ui.nav('连接管理');
  await p.getByRole('button',{name:'编辑连接',exact:true}).first().click();
  const connectionForm=p.getByRole('dialog',{name:'编辑连接',exact:true});
  await connectionForm.getByLabel('连接名称').fill('馆藏');
  await ui.response(()=>connectionForm.getByRole('button',{name:'仅保存'}).click(),
    r=>r.url().endsWith('/connections/'+cid) && r.request().method()==='PUT');
  await p.getByRole('button',{name:'馆藏',exact:true}).first().waitFor();
  await ui.nav('文档工作台','documents');
  await pending.getByText(/待处理 1 项/).waitFor();
  await panel.getByRole('group',{name:'原生聚合阶段数组'}).locator('.view-lines').filter({hasText:'archive'}).waitFor();
  await ui.edit('原生聚合阶段数组','[]');
  await pending.waitFor({state:'hidden'});
  await panel.getByRole('tab',{name:'条件查询',exact:true}).click();
  passed('BUG-004 连接改名前后同一标签的写入聚合草稿可恢复，未自动执行');
  assert.equal((await mongo.client.db('library').listCollections({name:'archive'}).toArray()).length,0);
  const add=panel.getByRole('button',{name:/新增文档/});
  await add.click();
  const insert=p.getByRole('dialog',{name:'新增文档',exact:true});
  await ui.edit('新增文档','{"_id":70,"name":"draft70"}',insert);
  const save=insert.getByRole('button',{name:/^保\s*存$/});
  await save.click();
  const confirm=p.locator('.ant-modal-confirm:visible');
  await confirm.waitFor();
  await execute(api,cid,'admin',{renameCollection:'library.books',to:'library.moved',dropTarget:false});
  const [rejected]=await Promise.all([
    p.waitForResponse(r=>r.url().endsWith('/execute') && r.request().postDataJSON()?.command?.insert),
    confirm.locator('.ant-modal-confirm-btns button').last().click(),
  ]);
  assert.equal(rejected.status(),409);
  assert.equal((await rejected.json()).error.code,'TARGET_CHANGED');
  await insert.getByText(/旧标签已停止写入/).waitFor();
  assert(await save.isDisabled());
  await insert.locator('.view-lines').filter({hasText:'draft70'}).waitFor();
  const db=mongo.client.db('library');
  assert.equal((await db.listCollections({name:'books'}).toArray()).length,0);
  assert.equal(await db.collection('moved').countDocuments(),3);
  await p.screenshot({path:path.join(folder,'stale-target.png')});
  await insert.getByRole('button',{name:/^取\s*消$/}).click();
  await execute(api,cid,'library',{create:'books'});
  await ui.nav('连接管理');
  await ui.nav('文档工作台','documents');
  await panel.getByText(/旧标签已停止写入/).waitFor();
  assert(await add.isDisabled());
  const staleTarget = panel.getByRole('alert').filter({ hasText: '旧标签已停止写入' });
  await staleTarget.getByRole('button',{name:'新建查询',exact:true}).click();
  await add.click();
  await ui.edit('新增文档','{"_id":71}',insert);
  await save.click();
  await ui.confirm();
  await insert.waitFor({state:'hidden'});
  assert.deepEqual(await books.find().toArray(),[{_id:71}]);
  await ui.nav('连接管理');
  await execute(api,cid,'library',{drop:'books'});
  await ui.nav('文档工作台','documents');
  await panel.getByText(/旧标签已停止写入/).waitFor();
  assert(await add.isDisabled());
  assert.equal((await db.listCollections({name:'books'}).toArray()).length,0);
  passed('BUG-005 另一登录在确认期间改名，旧请求被拒，草稿保留。同名重建仅新标签可写，删除后旧标签失效');
  await ui.nav('连接管理');
  const testRow=async (name:string)=>{
    const row=p.locator('.connection-table .ant-table-row').filter({hasText:name});
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url().endsWith('/test') && r.request().method()==='POST'),
      row.getByRole('button',{name:/测\s*试/}).click(),
    ]);
    return response;
  };
  const result=p.locator('.test-access');
  assert.equal((await testRow('馆藏')).status(),200);
  await result.getByText('查看原始结果').click();
  await result.locator('.json-preview-text').filter({hasText:'topology'}).waitFor();
  assert((await testRow('不可达')).status()>=400);
  await p.getByRole('region',{name:'连接测试'}).getByRole('alert').first().waitFor();
  assert.equal(await result.count(),0,'failed target must never display the old successful result');
  passed('BUG-008 A 测试成功后测试不可达 B，错误区域不再保留 A 的响应');
  const status=p.getByRole('region',{name:'连接测试'});
  await status.getByText('测试失败').waitFor();
  await status.getByText('不可达',{exact:true}).waitFor();
  assert.equal((await testRow('馆藏')).status(),200);
  await status.getByText('测试成功').waitFor();
  await status.getByText('馆藏',{exact:true}).waitFor();
  assert.deepEqual(ui.pageErrors,[]);
} catch (error) {
  await page?.screenshot({path:path.join(folder,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,'checks.json'),JSON.stringify(checks,null,2));
  if(!service.desktop) await browser?.close();
  await service.close().finally(()=>fixtures.close());
  console.log(folder);
}
