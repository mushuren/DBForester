import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { directories, Fixtures, Service, HttpClient, createConnection, port, root } from './harness.js';
import { BrowserJourney } from './browser-journey.js';

const folder=path.join(root,'artifacts/execution-workflows',String(Date.now()));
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
  await ui.nav('命令目录','catalog');
  const catalog=p.locator('[data-workspace-page="catalog"]:not([hidden])');
  const cmd=catalog.getByRole('button',{name:/执行命令/});
  const result=catalog.locator('#catalog-result');
  const title=result.locator('.catalog-result-target');
  const choose=async (selected:string,database:string,body:object)=>{
    await catalog.locator('[data-command="'+selected+'"]').click();
    await catalog.getByLabel('命令执行数据库').fill(database);
    await ui.edit('命令参数 · Extended JSON',JSON.stringify(body));
  };
  let executions=0;
  p.on('request',request=>{if(request.url().endsWith('/execute')) executions++;});
  await choose('ping','admin',{ping:1});
  await ui.response(()=>cmd.click(),r=>r.url().endsWith('/execute'));
  await result.getByRole('group',{name:'执行结果',exact:true}).waitFor();
  const cancel=async()=>{
    await choose('delete','library',{delete:'books',deletes:[{q:{_id:1},limit:1}]});
    await cmd.click();
    const dialog=p.locator('.ant-modal-confirm:visible');
    await dialog.getByRole('button',{name:/取\s*消/}).click();
    await dialog.waitFor({state:'hidden'});
    await catalog.getByRole('tab',{name:/执行结果/}).click();
  };
  await cancel();
  assert.equal((await title.innerText()).trim(),'ping · admin');
  assert.equal(executions,1);
  await result.locator('.view-lines').filter({hasText:'ok'}).waitFor();
  assert.equal(await books.countDocuments(),237);
  assert.equal((await catalog.locator('.catalog-operation-title').innerText()).trim(),'ping');
  await choose('ping','library',{find:'books',filter:{},batchSize:1});
  await ui.response(()=>cmd.click(),r=>r.url().endsWith('/execute'));
  await result.getByRole('group',{name:'执行结果',exact:true}).waitFor();
  assert.equal((await title.innerText()).trim(),'find · library');
  const cursor=await result.locator('code').first().innerText();
  await cancel();
  assert.equal((await title.innerText()).trim(),'find · library');
  assert.equal(await result.locator('code').first().innerText(),cursor);
  assert.equal(executions,2);
  await ui.response(()=>result.getByRole('button',{name:/下一批/}).click(),r=>r.url().endsWith('/action') && r.request().postDataJSON().action==='next');
  passed('BUG-006 取消删除保留前次目标、返回与游标，标题按实际发送命令显示');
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
