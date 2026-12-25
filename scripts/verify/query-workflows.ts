import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { directories, Fixtures, Service, HttpClient, createConnection, port, root } from './harness.js';
import { BrowserJourney } from './browser-journey.js';

const folder=path.join(root,'artifacts/query-workflows',String(Date.now()));
const binaries=await directories(), fixtures=new Fixtures(path.join(folder,'mongo'),binaries.mongo);
const service=new Service(path.join(folder,'instance'),binaries.tools,await port());
let browser:Pick<Browser,'newPage'|'close'>|undefined, page:Page|undefined;
const checks:string[]=[];
function passed(name:string){checks.push(name);console.log('PASS '+name);}
try {
  const mongo=await fixtures.standalone();
  const books=mongo.client.db('library').collection<{_id:number;[key:string]:unknown}>('books');
  await books.insertMany(Array.from({length:237},(_,i)=>({_id:i+1,title:'Book '+(i+1),stock:8})));
  await service.start();
  const api=new HttpClient(service.url), setup=await service.setup(api);
  const cid=await createConnection(api,mongo.uri,'编辑验收');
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
  const db=mongo.client.db('library');
  await ui.selectResource('resource-collection','books');
  await ui.nav('文档工作台','documents');
  const panel=p.locator('.dq-panel:visible');
  const run=panel.getByRole('button',{name:/运行查询/});
  const info=panel.locator('.dq-result-info');
  const stale=panel.getByText(/上次查询结果.*重新查询/);
  const set=(value:string)=>ui.edit('筛选条件',value);
  const success=async()=>{
    const read=await ui.response(()=>run.click(),r=>r.url().endsWith('/execute'));
    assert.equal(read.status(),200);
    await info.filter({hasText:/已加载 100 条/}).waitFor();
    await stale.waitFor({state:'hidden'});
  };
  const actions=async (disabled:boolean)=>{
    const button=panel.getByRole('button',{name:'文档操作',exact:true}).first();
    await button.click();
    const menu=p.locator('.ant-dropdown:visible');
    const edit=menu.getByRole('menuitem',{name:/^编\s*辑$/});
    await edit.waitFor();
    assert.equal(await edit.isDisabled(),disabled,'edit requires a current query');
    assert.equal(await menu.getByRole('menuitem',{name:/^删\s*除$/}).isDisabled(),disabled);
    assert(await menu.getByRole('menuitem',{name:'复制当前结果'}).isEnabled());
    assert(await menu.getByRole('menuitem',{name:'查看文档'}).isEnabled());
    await info.click();
    await menu.waitFor({state:'hidden'});
  };
  await success();
  await actions(false);
  await set('{stock:7}');
  await actions(true);
  await stale.waitFor();
  await panel.getByRole('button',{name:'更多文档操作'}).click();
  await p.getByRole('menuitem',{name:'按筛选批量更新'}).click();
  const batch=p.getByRole('dialog',{name:'按当前筛选条件批量更新'});
  await batch.locator('code [data-json-token=key]').filter({hasText:'stock'}).waitFor();
  assert.equal(JSON.parse(await batch.locator('code').innerText()).stock,7);
  await batch.getByRole('button',{name:/^取\s*消$/}).click();
  await batch.waitFor({state:'hidden'});
  await set('{}');
  await success();
  for(let i=1;i<=4;i++){
    await panel.getByRole('button',{name:/下\s*一\s*页/}).click();
    await panel.getByText('第 '+(25*i+1)+'–'+(25*i+25)+' 条',{exact:true}).waitFor();
  }
  await panel.getByText('第 101–125 条').waitFor();
  await set('{stock:{$ggt:1}}');
  const [failure]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/execute')),run.click()]);
  assert.equal(failure.status(),503);
  await stale.waitFor();
  await panel.getByText('第 101–125 条').waitFor();
  await actions(true);
  await set('{stock:');
  await run.click();
  await panel.getByText(/语法错误/).first().waitFor();
  await actions(true);
  await set('{}');
  await success();
  if(!service.desktop){
    await p.route('**/execute',route=>route.abort('timedout'),{times:1});
    await run.click();
    await stale.waitFor();
    await actions(true);
    await success();
  }
  await actions(false);
  let extraQueries=0;
  p.on('request',req=>{if(req.url().endsWith('/execute'))extraQueries++;});
  for (let i=1;i<=9;i++) {
    await panel.getByRole('button',{name:/下\s*一\s*页/}).click();
    await panel.getByText('第 '+(25*i+1)+'–'+Math.min(25*i+25,237)+' 条',{exact:true}).waitFor();
    if(i===4||i===9) {
      assert.match(await info.innerText(),i===4?/累计已加载 200 条/:/累计已加载 237 条/);
      await panel.getByRole('button',{name:/历\s*史/}).click();
      const record=p.locator('.dq-record:visible').first();
      await record.waitFor();
      assert.match(await record.innerText(),/首次加载 100 条/);
      await record.locator('pre [data-json-token=key]').first().waitFor();
      assert.equal(JSON.parse(await record.locator('pre').innerText()).find,'books');
      await p.locator('.ant-drawer-close:visible').click();
      await record.waitFor({state:'hidden'});
    }
  }
  assert.equal(extraQueries,0,'no additional find or count for page navigation');
  assert(await panel.getByRole('button',{name:/下\s*一\s*页/}).isDisabled());
  passed('BUG-016 首次加载 100，跨批累计 200，末页 226–237，未追加全量计数');
  assert.equal(await books.countDocuments(),237);
  passed('BUG-007 改条件、语法错误、服务端错误和网络失败后旧数据只可查看复制，成功查询解除限制');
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
