import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { directories, Fixtures, Service, HttpClient, createConnection, port, root } from './harness.js';
import { BrowserJourney } from './browser-journey.js';

const folder=path.join(root,'artifacts/write-errors',String(Date.now()));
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
  await ui.selectResource('resource-collection','books');
  await ui.nav('命令目录','catalog');
  const catalog=p.locator('[data-workspace-page="catalog"]:not([hidden])');
  const cmd=catalog.getByRole('button',{name:/执行命令/});
  const result=catalog.locator('#catalog-result');
  const choose=async (selected:string,database:string,body:object)=>{
    await catalog.locator('[data-command="'+selected+'"]').click();
    await catalog.getByLabel('命令执行数据库').fill(database);
    await ui.edit('命令参数 · Extended JSON',JSON.stringify(body));
  };
  const send=async(ids:number[],ordered=true)=>{
    await choose('insert','library',{insert:'books',documents:ids.map(_id=>({_id})),ordered});
    await cmd.click();
    const d=p.locator('.ant-modal-confirm:visible');
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url().endsWith('/execute')),
      d.locator('.ant-modal-confirm-btns button').last().click(),
    ]);
    assert.equal(response.status(),422);
    await d.waitFor({state:'hidden'});
    await result.locator('.write-error-list').waitFor();
    return (await response.json()).error.details;
  };
  const rows=result.locator('.write-error-list tr.ant-table-row');
  const first=await send([801,1,802]);
  assert.equal(first.writeErrors[0].index,1);
  assert.equal(await rows.count(),1);
  assert.equal((await rows.first().locator('td').first().innerText()).trim(),'1');
  assert.equal(await books.countDocuments({_id:801}),1);
  assert.equal(await books.countDocuments({_id:802}),0);
  await result.getByText(/成功 1 项，失败 1 项，未执行 1 项/).waitFor();
  const retry=await send([1]);
  assert.equal(retry.writeErrors[0].index,0);
  assert.equal(await rows.count(),1,'the retry must not retain an earlier failed index');
  assert.equal((await rows.first().locator('td').first().innerText()).trim(),'0');
  assert.equal(await books.countDocuments({_id:801}),1);
  assert.equal(await books.countDocuments({_id:802}),0);
  assert.deepEqual(first.operationCounts,{total:3,succeeded:1,failed:1,unattempted:1});
  assert.deepEqual(retry.operationCounts,{total:1,succeeded:0,failed:1,unattempted:0});
  passed('BUG-010 重试仅展示本次失败索引，已写入和未执行项均未重放');
  await choose('bulkWrite','admin',{bulkWrite:1,ordered:false,errorsOnly:false,
    nsInfo:[{ns:'library.books'}],ops:Array.from({length:105},(_,i)=>({insert:0,document:{_id:i+1}})),cursor:{batchSize:100}});
  await cmd.click();
  await ui.confirm();
  const list=result.locator('.write-error-list');
  await list.getByText(/失败项目 · 100$/).waitFor();
  await ui.response(()=>result.getByRole('button',{name:/下一批/}).click(),r=>r.url().endsWith('/action')&&r.request().postDataJSON().action==='next');
  await list.getByText(/失败项目 · 105$/).waitFor();
  assert.equal(await books.countDocuments(),238);
  passed('BUG-010 同一次 bulkWrite 续读保留前批 100 条并追加 5 条，无串批');
  for(const count of [99,100,101,125]){
    const stats=await send([900+count,...Array(count).fill(1)],false);
    const shown=Math.min(100,count);
    assert.equal(stats.writeErrorsTotal,count);
    assert.equal(stats.writeErrorsTruncated,count>shown);
    assert.equal(stats.writeErrors.length,shown);
    assert.equal(stats.counts.n,1);
    await list.getByText(new RegExp('失败项目 · '+shown+'$')).waitFor();
    await list.getByText('本页第 1–5 条明细').waitFor();
    if(count>shown) await result.getByText('错误明细已截断。失败共 '+count+' 项，已收到 100 条明细，缺少 '+(count-shown)+' 条。').waitFor();
    else assert.equal(await result.getByText(/错误明细已截断/).count(),0);
    assert.equal(await books.countDocuments({_id:900+count}),1);
  }
  assert.equal(await books.countDocuments(),242);
  passed('BUG-011 99、100、101、125 项错误的总数、截断提示及当前页明细正确');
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
