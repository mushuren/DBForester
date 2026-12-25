import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { directories, Fixtures, Service, HttpClient, createConnection, port, root } from './harness.js';
import { BrowserJourney } from './browser-journey.js';

const folder=path.join(root,'artifacts/gridfs-targets',String(Date.now()));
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
  await db.collection('fs.files').insertOne({filename:'old.txt',uploadDate:new Date(),length:0,chunkSize:261120});
  await ui.nav('GridFS 文件','gridfs');
  const pane=p.locator('[data-workspace-page="gridfs"]:not([hidden])');
  const input=pane.locator('.control-row input.ant-input').first();
  const upload=pane.getByRole('button',{name:/上传文件/});
  const remove=pane.getByRole('button',{name:/删\s*除/}).first();
  const load=pane.getByRole('button',{name:'加载文件'});
  const file=pane.locator('input[type=file]');
  const example={name:'archive.txt',mimeType:'text/plain',buffer:Buffer.from('archive')};
  await pane.getByRole('row').filter({hasText:'old.txt'}).waitFor();
  assert(await upload.isEnabled());
  await input.fill('archive');
  assert(await upload.isDisabled(),'upload stopped until the requested target has loaded');
  assert(await remove.isDisabled(),'delete stopped while the old file list is visible');
  const select=async(name:string)=>{
    await input.fill(name);
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url().includes('/gridfs?') && r.request().method()==='GET' && new URL(r.url()).searchParams.get('bucket')===name),
      load.click(),
    ]);
    return response;
  };
  assert((await select('t'.repeat(257))).status()>=400);
  await pane.getByRole('alert').first().waitFor();
  assert(await upload.isDisabled());
  assert.equal((await select('archive')).status(),200);
  await pane.getByText(/当前目标.*library.*archive/).waitFor();
  const dialog=p.getByRole('dialog',{name:'上传文件'});
  const prepareUpload=async()=>{
    await file.setInputFiles(example);
    await dialog.getByText('编辑验收',{exact:true}).waitFor();
    await dialog.getByText('library / archive',{exact:true}).waitFor();
    await dialog.getByText(example.name,{exact:true}).waitFor();
  };
  await prepareUpload();
  await dialog.getByRole('button',{name:/取\s*消/}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await db.collection('archive.files').countDocuments(),0);
  await prepareUpload();
  const [sent]=await Promise.all([
    p.waitForResponse(r=>r.url().includes('/gridfs?') && r.request().method()==='POST'),
    dialog.getByRole('button',{name:'上传文件'}).click(),
  ]);
  assert.equal(sent.status(),200);
  const target=new URL(sent.url()).searchParams;
  assert.equal(target.get('database'),'library');
  assert.equal(target.get('bucket'),'archive');
  await pane.getByRole('row').filter({hasText:example.name}).waitFor();
  assert.equal(await db.collection('archive.files').countDocuments({filename:example.name}),1);
  assert.equal(await db.collection('fs.files').countDocuments(),1);
  assert.equal(await db.collection('fs.files').countDocuments({filename:example.name}),0);
  if(!service.desktop) {
    let ready!:()=>void,release!:()=>void,done!:()=>void;
    const started=new Promise<void>(r=>{ready=r;});
    const resume=new Promise<void>(r=>{release=r;});
    const finished=new Promise<void>(r=>{done=r;});
    await p.route(/\/gridfs\?.*bucket=fs&/,async route=>{
      const response=await route.fetch();
      ready();
      await resume;
      try { await route.fulfill({response}); } catch { /* the old request may already have been cancelled */ }
      finally { done(); }
    },{times:1});
    await input.fill('fs');
    await load.click();
    try {
      await Promise.race([started,p.waitForTimeout(5000).then(()=>{throw Error('延迟测试请求未到达');})]);
      assert(await upload.isDisabled());
      await select('archive');
      await pane.getByRole('row').filter({hasText:example.name}).waitFor();
    } finally {release();}
    await finished;
    await pane.getByText(/当前目标.*library.*archive/).waitFor();
    assert.equal(await pane.getByRole('row').filter({hasText:'old.txt'}).count(),0);
  }
  passed('BUG-012 输入未加载、加载失败和取消确认均不写入，确认与实际上传位置一致');
  const next=pane.getByRole('button',{name:'下一批',exact:true});
  const previous=pane.getByRole('button',{name:'上一批',exact:true});
  for (const count of [0,99,100,101,200]) {
    const name='batch'+count;
    const files=db.collection(name+'.files');
    if (count) await files.insertMany(Array.from({length:count},(_,i)=>({
      filename:'item-'+i+'.txt',uploadDate:new Date(),length:0,chunkSize:261120,
    })));
    const first=await select(name);
    assert.equal((await first.json()).has_more,count>100);
    await pane.getByText(new RegExp('当前目标.*'+name+'$')).waitFor();
    assert(await previous.isDisabled());
    assert.equal(await next.isEnabled(),count>100);
    if (!count) { assert.equal(await pane.locator('tr.ant-table-row').count(),0); continue; }
    const range=(start:number,end:number)=>pane.getByText('第 '+start+' 至 '+end+' 条',{exact:true}).waitFor();
    await range(1,Math.min(count,100));
    if(count<=100) continue;
    const more=await ui.response(()=>next.click(),r=>r.url().includes('/gridfs?') && r.url().includes('offset=100'));
    await range(101,count);
    assert(await next.isDisabled());
    assert(await previous.isEnabled());
    const entries=[...(await first.json()).files,...(await more.json()).files];
    assert.equal(new Set(entries.map(item=>item.filename)).size,count);
    await pane.getByRole('row').filter({hasText:'item-100.txt'}).waitFor();
    if (count===101) {
      await remove.click();
      const d=p.getByRole('dialog',{name:'删除文件'});
      await d.locator('input').fill('item-100.txt');
      await ui.response(()=>d.getByRole('button',{name:'删除文件'}).click(),r=>r.url().includes('/gridfs/') && r.request().method()==='DELETE');
      await range(1,100);
      assert(await previous.isDisabled());
      assert(await next.isDisabled());
      assert.equal(await files.countDocuments(),100);
    } else {
      await previous.click();
      await range(1,100);
      await pane.getByRole('row').filter({hasText:'item-0.txt'}).waitFor();
    }
  }
  passed('BUG-020 0、99、100、101、200 个文件批次范围与前后导航正确，删除最后一项后返回有效批次');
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
