import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { directories, Fixtures, Service, HttpClient, createConnection, port, root } from './harness.js';
import { verifyComparisons } from './document-compare.js';
import { BrowserJourney } from './browser-journey.js';

const folder=path.join(root,'artifacts/document-writes',String(Date.now()));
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
  const launch=async(p:Page,username='acceptance-admin',password=setup.password)=>{
    const ui=new BrowserJourney(browser!,p,service.url,mongo.client,mongo.client,{folder,standalone:mongo.uri,replica:mongo.uri});
    await p.goto(service.url);
    await p.getByLabel('用户名',{exact:true}).fill(username);
    await p.getByLabel('密码',{exact:true}).fill(password);
    await p.getByRole('button',{name:/^登\s*录$/}).click();
    await p.getByRole('menuitem',{name:/文档工作台/}).waitFor();
    await ui.selectResource('resource-database','library');
    await ui.selectResource('resource-collection','books');
    await ui.nav('文档工作台','documents');
    const panel=p.locator('.dq-panel:visible');
    const dialog=p.getByRole('dialog',{name:'替换文档',exact:true});
    const open=async(filter:object)=>{
      await ui.edit('筛选条件',JSON.stringify(filter));
      await ui.response(()=>panel.getByRole('button',{name:/运行查询/}).click(),r=>r.url().endsWith('/execute'));
      await panel.locator('.dq-result-info').filter({hasText:'已加载 1 条'}).waitFor();
      await panel.getByRole('button',{name:'文档操作',exact:true}).first().click();
      const response=await ui.response(()=>p.locator('.ant-dropdown:visible').getByRole('menuitem',{name:/^编\s*辑$/}).click(),
        r=>r.url().endsWith('/execute')&&r.request().postDataJSON()?.command?.singleBatch===true);
      const original=(await response.json()).result.documents[0];
      await dialog.getByRole('group',{name:'替换文档'}).locator('textarea').first().waitFor({state:'attached'});
      return original;
    };
    async function save(){
      await dialog.getByRole('button',{name:/^保\s*存$/}).click();
      await ui.confirm();
    }
    const cancel=async()=>{
      await dialog.getByRole('button',{name:/^取\s*消$/}).click();
      await dialog.waitFor({state:'hidden'});
    };
    return {ui,p,dialog,panel,open,save,cancel};
  };
  page=service.desktop?service.desktop.page!:await browser.newPage({viewport:{width:1480,height:940}});
  const a=await launch(page);
  const inputs:string[]=[];
  page.on('request',req=>{
    if(req.method()==='POST' && /\/(execute|query-history|queries\/history)$/.test(req.url())) inputs.push(req.url());
  });
  await a.ui.edit('筛选条件','{date:ISODate("2026-02-29")}');
  await a.panel.getByRole('button',{name:/运行查询/}).click();
  await a.panel.getByText(/日期或时间无效/).waitFor();
  assert.deepEqual(inputs,[]);
  passed('BUG-021 非法日历日期未提交到执行或历史接口');
  const removed=await a.open({_id:2});
  const requests=inputs.length;
  await a.ui.edit('替换文档',String.raw`{"stock":{"count":1,"cou\u006et":2}}`);
  await a.dialog.getByRole('button',{name:/^保\s*存$/}).click();
  await a.dialog.getByText(/字段重复.*stock.*count/).first().waitFor();
  assert.equal(inputs.length,requests);
  assert.equal((await books.findOne({_id:2}))?.stock,8);
  passed('BUG-022 嵌套转义重名字段在发出请求前被阻止，原文不变');
  await a.ui.edit('替换文档',JSON.stringify({...removed,title:'draft'}));
  await books.deleteOne({_id:2});
  await a.save();
  await a.dialog.getByText(/文档已不存在，草稿已保留/).waitFor();
  assert.equal(await books.countDocuments({_id:2}),0);
  assert.equal(await a.panel.getByText(/写入已完成/).count(),0);
  assert(await page.locator('.pending-edits-trigger').isVisible());
  await a.cancel();
  passed('BUG-003 删除后的保存保留草稿，不重新插入或误报成功');
  await a.open({_id:3});
  await a.save();
  await page.getByText('文档内容未变化').waitFor();
  await a.dialog.waitFor({state:'hidden'});
  passed('BUG-003 未修改的匹配记录单独提示');
  await verifyComparisons(mongo.client,api,cid);
  passed('BUG-002 独立驱动修改数值类型、数组、对象顺序、特殊字段和大小写');
  const conflict=a.dialog.getByRole('region',{name:'文档冲突'});
  const overwrite=a.dialog.getByRole('button',{name:'用草稿覆盖此版本'});
  const original=await a.open({_id:1});
  await a.ui.edit('替换文档',JSON.stringify({...original,title:'Draft A'}));
  await books.updateOne({_id:1},{$set:{stock:2,external:'changed'}});
  await a.save();
  await conflict.getByText('$.external',{exact:true}).waitFor();
  assert.equal((await books.findOne({_id:1}))!.title,'Book 1');
  await conflict.locator('.dq-diff-table [data-json-token=string]').first().waitFor();
  const full=conflict.locator('.dq-diff-full pre');
  assert.equal(await full.count(),0);
  await conflict.getByText('查看三份完整文档').click();
  await full.nth(2).locator('[data-json-token=key]').first().waitFor();
  const versions=(await full.allTextContents()).map(value=>JSON.parse(value));
  assert.deepEqual(versions.map(value=>value.title),['Book 1','Book 1','Draft A']);
  assert.equal(versions[1].external,'changed');
  await page.screenshot({path:path.join(folder,'conflict.png')});
  await conflict.getByText('查看三份完整文档').click();
  await overwrite.click();
  await books.updateOne({_id:1},{$set:{third:true}});
  await a.ui.confirm();
  await conflict.getByText('$.third',{exact:true}).waitFor();
  assert.equal((await books.findOne({_id:1}))!.stock,2);
  await overwrite.click();await a.ui.confirm();
  await a.dialog.waitFor({state:'hidden'});
  assert.deepEqual(await books.findOne({_id:1}),{_id:1,title:'Draft A',stock:8});
  passed('BUG-002 外部写入与确认期间再次写入均拦截，核对后才覆盖');
  if(!service.desktop){
    const member=await api.call('POST','/api/members',{username:'editor',password:setup.password});
    await api.call('PUT','/api/connections/'+cid+'/grants',{user_id:member.member.id,role:'editor'});
    for(const username of ['editor','acceptance-admin']){
      const b=await launch(await browser.newPage({viewport:{width:1440,height:900}}),username);
      const draft=await a.open({_id:1});
      const latest=await b.open({title:'Draft A'});
      await b.ui.edit('替换文档',JSON.stringify({...latest,changedBy:username}));
      await b.save();
      await b.dialog.waitFor({state:'hidden'});
      await a.ui.edit('替换文档',JSON.stringify({...draft,stock:42}));
      await a.save();
      await conflict.getByText('$.changedBy',{exact:true}).waitFor();
      assert.equal((await books.findOne({_id:1}))!.changedBy,username);
      await a.dialog.getByRole('button',{name:'保留草稿继续编辑'}).click();
      await a.dialog.getByRole('group',{name:'替换文档'}).locator('textarea').first().waitFor({state:'attached'});
      await a.cancel();
      assert.deepEqual(b.ui.pageErrors,[]);
      await b.p.close();
      passed('BUG-002 独立登录冲突 '+username);
    }
  }
  await books.insertOne({_id:4,body:'x'.repeat(2_200_000),hidden:'keep'});
  await a.panel.getByRole('button',{name:/更多选项/}).click();
  await a.ui.edit('投影','{"_id":1}');
  await a.open({_id:4});
  const input=a.dialog.getByRole('group',{name:'替换文档'}).locator('textarea').first();
  await input.focus();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('End');
  await page.keyboard.insertText('"added":true,');
  await a.dialog.getByRole('button',{name:/^保\s*存$/}).click();
  await page.locator('.ant-modal-confirm .ant-pagination-next').click();
  await a.ui.confirm();
  await a.dialog.waitFor({state:'hidden'});
  const large=await books.findOne({_id:4});
  assert.equal(large?.hidden,'keep');
  assert.equal(large?.added,true);
  assert.ok(large?.body==='x'.repeat(2_200_000));
  passed('BUG-009 220 万字符文档投影后编辑保存，未展示字段完整');
  assert.deepEqual(a.ui.pageErrors,[]);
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
