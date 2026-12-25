import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium,type Browser,type Page,type Route } from 'playwright';
import type { DesktopBridge } from '../../src/shared/desktop.js';
import type { PendingEditSummary } from '../../src/shared/pending-edits.js';
import { DesktopRuntime } from './desktop-runtime.js';
import { BrowserJourney } from './browser-journey.js';
import { Fixtures,Service,HttpClient,createConnection,root,port,until } from './harness.js';

const directory=path.join(root,'artifacts/exit-pending-edits','run-'+Date.now());
await fs.mkdir(directory,{recursive:true});
const fixtures=new Fixtures(path.join(directory,'mongo'),process.env.MONGO_BIN_DIR??path.join(root,'.runtime/mongodb-win32-x86_64-windows-8.0.38/bin'));
const records:Record<string,unknown>[]=[];
const mongo=await fixtures.replica('pendingEdits');
await mongo.client.db('pending_review').collection<{_id:number;marker:string}>('orders').insertOne({_id:1,marker:'saved'});
type DW=Window&{dbForesterDesktop:DesktopBridge};
async function inspect(surface:'web'|'desktop'){
 const web=surface==='web'?new Service(path.join(directory,'web'),process.env.MONGO_TOOLS_DIR??path.join(root,'.runtime/desktop/win32-x64/database-tools/bin'),await port(),'web'):undefined;
 const desktop=surface==='desktop'?new DesktopRuntime(path.join(directory,'desktop-home'),createRequire(import.meta.url)('electron'),[root,'--force-device-scale-factor=1']):undefined;
 let browser:Browser|undefined,p:Page|undefined,current='setup';const errors:string[]=[];
 try{
  if(web){await web.start();browser=await chromium.launch({channel:'msedge',headless:true});p=await browser.newPage({viewport:{width:1440,height:1000}});}
  else p=await desktop!.start();
  const page=p!;page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
  const url=web?.url??desktop!.url,http=new HttpClient(url),password=randomBytes(20).toString('hex');
  const instance=JSON.parse(await fs.readFile(web?path.join(web.directory,'instance.json'):path.join(desktop!.home,'data/instance.json'),'utf8'));
  await http.call('POST','/api/auth/setup',{username:'pending-owner',password,setup_token:instance.bootstrapToken});
  const cid=await createConnection(http,mongo.uri,'编辑连接 A'),other=await createConnection(http,mongo.uri,'编辑连接 B');
  const ui=new BrowserJourney(browser??desktop!.browser(),page,url,mongo.client,mongo.client,{folder:directory,standalone:mongo.uri,replica:mongo.uri},desktop?.download.bind(desktop));
  ui.connectionId=cid;ui.connectionName='编辑连接 A';
  async function login(){await page.getByLabel('用户名',{exact:true}).fill('pending-owner');await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:/^登\s*录$/}).click();await page.locator('#resource-database').waitFor();}
  async function target(db='pending_review',coll='orders'){for(const [id,value] of [['resource-database',db],['resource-collection',coll]]){await page.locator('#'+id).fill(value);await page.locator('#'+id).press('Enter');}}
  async function pending(){return page.evaluate(()=>JSON.parse(document.documentElement.dataset.workspaceDrafts??'[]') as PendingEditSummary[]);}
  async function count(n:number){await until(async()=> (await pending()).length===n,7000);}
  async function unloading(){return page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;});}
  const composer=()=>page.getByRole('dialog',{name:'新建任务',exact:true});
  const toolLabel='工具参数（JSON；原生命令行选项放在 native_options 对象中）';
  async function editTool(text='{"gzip":true}'){await ui.nav('官方工具与任务','tools');await page.getByRole('button',{name:'新建任务',exact:false}).click();await ui.edit(toolLabel,text,composer());}
  async function closeTool(){await composer().getByRole('button',{name:/^关\s*闭$/}).last().click();await composer().waitFor({state:'hidden'});}
  async function viewItem(label:string){await page.getByRole('button',{name:/^待处理 \d+ 项$/}).click();await page.getByRole('dialog',{name:'待处理编辑',exact:true}).getByRole('button',{name:label,exact:true}).click();}
  async function logout(){await page.getByRole('button',{name:'pending-owner',exact:false}).click();await page.getByRole('menuitem',{name:'退出登录',exact:false}).click();}
  async function shot(name:string){
   await page.waitForTimeout(350);const output=path.join(directory,surface+'-'+name+'.png');
   if(desktop){const data=await desktop.application!.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));await fs.writeFile(output,Buffer.from(data,'base64'));}
   else await page.screenshot({path:output});
  }
  async function check(name:string,action:()=>Promise<void>){current=name;await action();records.push({surface,name,status:'passed'});console.log('PASS '+surface+' '+name);}
  await page.goto(url);await login();await target();
  await check('只读查询与查询设置不会产生待处理编辑',async()=>{
   await ui.nav('文档工作台','documents');
   await ui.edit('筛选条件','{"marker":"saved"}');await page.getByRole('button',{name:/更多选项/}).click();await ui.edit('投影','{"marker":1}');await ui.edit('排序','{"marker":-1}');
   await page.getByLabel('返回上限',{exact:true}).fill('3');
   const response=page.waitForResponse(r=>r.url().endsWith('/execute')&&r.request().postDataJSON()?.command?.find);
   await page.getByRole('button',{name:'运行查询',exact:false}).click();assert.equal((await response).status(),200);
   await page.getByRole('tab',{name:'聚合管道',exact:true}).click();
   await ui.edit('原生聚合阶段数组','[{"$match":{"marker":"saved"}}]');
   await count(0);assert.equal(await unloading(),false);
   await ui.nav('命令目录','catalog');
   await page.locator('[data-command="find"]').click();
   await ui.edit('命令参数 · Extended JSON','{"find":"orders","filter":{"marker":"saved"},"limit":1}');
   await page.getByRole('button',{name:'执行命令',exact:false}).click();await page.waitForTimeout(400);
   await count(0);assert.equal(await unloading(),false);
   await page.reload();await page.locator('#resource-database').waitFor();await count(0);await target();
  });
  await check('打开默认表单不提醒，实际修改按表单合并，恢复原值清除',async()=>{
   await ui.nav('索引管理','indexes');await page.getByRole('button',{name:'创建索引',exact:false}).first().click();
   const form=page.getByRole('dialog',{name:'创建索引',exact:true});await count(0);
   const name=form.getByPlaceholder('例如：created_at_desc');await name.fill('pending_index');await count(1);
   await ui.edit('选项（例如 unique、expireAfterSeconds、partialFilterExpression、collation）','{"unique":true}',form);await count(1);
   await name.fill('');await ui.edit('选项（例如 unique、expireAfterSeconds、partialFilterExpression、collation）',' { } ',form);await count(0);
   await form.getByRole('button',{name:/^取\s*消$/}).click();
   await ui.nav('数据库与集合','databases');await page.getByRole('button',{name:'创建数据库 / 集合',exact:false}).click();
   const create=page.getByRole('dialog',{name:'创建数据库 / 集合',exact:true});await count(0);
   await create.getByLabel('集合名称',{exact:true}).fill('pending_collection');await count(1);
   await create.getByRole('button',{name:/^取\s*消$/}).click();await count(0);
  });
  await check('文档编辑成功清除，失败和部分成功保留并标为待核对',async()=>{
   await ui.nav('文档工作台','documents');await page.getByRole('button',{name:'新增文档',exact:false}).click();
   let editor=page.getByRole('dialog',{name:'新增文档',exact:true});await count(0);
   await ui.edit('新增文档','{"marker":"'+surface+'-insert"}',editor);await count(1);
   await editor.getByRole('button',{name:/^保\s*存$/}).click();await ui.confirm();await editor.waitFor({state:'hidden'});await count(0);
   await page.getByRole('button',{name:'新增文档',exact:false}).click();editor=page.getByRole('dialog',{name:'新增文档',exact:true});
   await ui.edit('新增文档','not-json',editor);await editor.getByRole('button',{name:/^保\s*存$/}).click();await count(1);
   await ui.edit('新增文档','[{"_id":'+(surface==='web'?101:102)+'},{"_id":1}]',editor);
   await editor.getByRole('button',{name:/^保\s*存$/}).click();
   const confirm=page.getByRole('dialog').filter({has:page.locator('.confirm-content')});await confirm.locator('.ant-modal-confirm-btns button').last().click();
   await until(async()=>(await pending())[0]?.status==='review');
   assert(await editor.isVisible());await shot('partial-document');
   await editor.getByRole('button',{name:/^取\s*消$/}).click();await count(0);
  });
  await check('工具草稿关闭可恢复，成功提交只确认发送时内容',async()=>{
   await ui.nav('官方工具与任务','tools');await page.getByRole('button',{name:'新建任务',exact:false}).click();await count(0);
   await ui.edit(toolLabel,'{"gzip":true}',composer());await count(1);await closeTool();
   await viewItem('查看 官方工具与任务 新建 mongodump 任务');await composer().waitFor();
   let held:Route|undefined;await page.route('**/api/connections/*/jobs',route=>{if(route.request().method()==='POST')held=route;else void route.continue();});
   await composer().getByRole('button',{name:'预览并运行',exact:true}).click();
   const confirm=page.getByRole('dialog',{name:'开始备份',exact:true});
   await confirm.getByRole('button',{name:'开始备份',exact:true}).click();await until(async()=>!!held);
   await ui.edit(toolLabel,'{"gzip":false}',composer());
   const response=await held!.fetch();assert(response.ok(),await response.text());await held!.fulfill({response});await page.unroute('**/api/connections/*/jobs');
   await composer().waitFor({state:'hidden'});await count(1);
   await viewItem('查看 官方工具与任务 新建 mongodump 任务');await ui.edit(toolLabel,' { "gzip": true } ',composer());await count(0);await closeTool();
   await until(async()=>!(await http.call('GET','/api/connections/'+cid+'/jobs')).jobs.some((j:any)=>['queued','running'].includes(j.state)),20000);
  });
  await check('跨页面资源连接定位使用原始作用域，显示实际执行目标',async()=>{
   await ui.nav('命令目录','catalog');await page.locator('[data-command="insert"]').click();
   await page.getByLabel('命令执行数据库',{exact:true}).fill('pending_target');
   await ui.edit('命令参数 · Extended JSON','{"insert":"actual_orders","documents":[{"a":1}]}');await count(1);
   assert.equal((await pending())[0].database,'pending_target');assert.equal((await pending())[0].collection,'actual_orders');
   await ui.nav('实例概览','overview');await target('admin','');
   await page.locator('.connection-selector .ant-select-selector').click();await page.locator('.ant-select-dropdown:visible').getByText('编辑连接 B',{exact:true}).click();
   await until(async()=>await page.locator('.workspace-title').innerText()==='编辑连接 B');
   await viewItem('查看 命令目录 命令编辑 · insert');
   await until(async()=>await page.locator('.workspace-title').innerText()==='编辑连接 A');
   await page.getByLabel('命令执行数据库',{exact:true}).waitFor();
   assert.equal(await page.locator('#resource-database').inputValue(),'pending_review');
   assert.equal(await page.locator('#resource-collection').inputValue(),'orders');
   assert.equal(await page.getByLabel('命令执行数据库',{exact:true}).inputValue(),'pending_target');
   await shot('located-command');assert(await unloading());
   await ui.edit('命令参数 · Extended JSON','{"find":"orders","filter":{}}');await count(0);
  });
  await check('连接和成员实际修改可提醒，敏感值不进入摘要，取消后清除',async()=>{
   await ui.nav('连接管理');await page.getByRole('button',{name:'编辑连接',exact:true}).first().click();
   const connection=page.getByRole('dialog',{name:'编辑连接',exact:true});await count(0);
   await connection.getByLabel('MongoDB URI（留空保留原凭据）',{exact:true}).fill('mongodb://user:private-secret@localhost');
   await count(1);assert(!JSON.stringify(await pending()).includes('private-secret'));
   await connection.getByLabel('MongoDB URI（留空保留原凭据）',{exact:true}).fill('');await count(0);
   await connection.getByRole('button',{name:/^取\s*消$/}).click();
   await ui.nav('团队与授权');await page.getByRole('button',{name:'添加成员',exact:true}).click();
   const member=page.getByRole('dialog',{name:'添加后台成员',exact:true});await count(0);
   await member.getByLabel('用户名',{exact:true}).fill('pending-member');await member.getByLabel('密码',{exact:true}).fill('temporary-private-secret');await count(1);
   assert(!JSON.stringify(await pending()).includes('temporary-private-secret'));assert(await unloading());
   if(web){const ask=page.waitForEvent('dialog');await page.evaluate(()=>{setTimeout(()=>location.reload(),0);});const native=await ask;assert.equal(native.type(),'beforeunload');await native.dismiss();assert.equal(await member.getByLabel('密码',{exact:true}).inputValue(),'temporary-private-secret');}
   await member.getByRole('button',{name:/^保\s*存$/}).click();await member.waitFor({state:'hidden'});await count(0);
  });
  await check('只改格式不提醒，用户角色分组编辑有实际变更才提醒',async()=>{
   await ui.nav('用户与角色','principals');await page.getByRole('tab',{name:'用途分组',exact:true}).click();
   await page.getByRole('button',{name:'创建分组',exact:true}).click();const group=page.getByRole('dialog',{name:'创建用途分组',exact:true});await count(0);
   for (const label of ['角色名称','分组显示名称','分组用途说明']) {
    const field=group.getByRole('textbox',{name:label,exact:true});
    await field.fill('pending_group');await count(1);
    await field.fill('');await count(0);
   }
   await group.getByRole('button',{name:/^关\s*闭$/}).last().click();
   await page.getByRole('tab',{name:'数据库用户',exact:true}).click();await page.getByRole('button',{name:'创建用户',exact:true}).click();
   const principal=page.getByRole('dialog',{name:'创建用户',exact:true});await count(0);
   const name=principal.getByLabel('用户名',{exact:true});await name.fill('pending-user');await count(1);await name.fill('');await count(0);
   await principal.getByRole('button',{name:/^关\s*闭$/}).last().click();
  });
  await editTool('{"gzip":false}');await closeTool();await count(1);
  await check('待处理清单窄屏与缩放布局',async()=>{
   if(web){await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:/^待处理/}).click();await shot('390-list');}
   else {
    await page.getByRole('button',{name:/^待处理/}).click();await shot('default-list');
    await desktop!.application!.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1000,700);w.webContents.setZoomFactor(1.25);});await shot('minimum-125-list');
   }
   const list=page.getByRole('dialog',{name:'待处理编辑',exact:true}),button=list.getByRole('button',{name:'查看 官方工具与任务 新建 mongodump 任务',exact:true});
   const box=await button.boundingBox(),size=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));assert(box&&box.x+box.width<=size.width&&box.y+box.height<=size.height);
   await page.keyboard.press('Escape');await list.waitFor({state:'hidden'});
   if(web)await page.setViewportSize({width:1440,height:1000});
   else await desktop!.application!.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1440,1000);w.webContents.setZoomFactor(1);});
   // Electron reports the resize before React switches back to the wide navigation.
   await page.getByRole('button',{name:'收起导航',exact:true}).waitFor();
  });
  if(desktop)await check('跨页查看先确认未缓存表单，取消后保留敏感输入',async()=>{
   await ui.nav('团队与授权');await page.getByRole('button',{name:'添加成员',exact:true}).click();
   const member=page.getByRole('dialog',{name:'添加后台成员',exact:true});
   await member.getByLabel('用户名',{exact:true}).fill('unsent-member');
   await member.getByLabel('密码',{exact:true}).fill('local-private-password');await count(2);
   for(const accept of [false,true]){
    await desktop.application!.evaluate(({app})=>app.quit());
    const prompt=await desktop.promptPage('退出 DBForester？');
    await desktop.dismissPrompt(prompt,'查看 官方工具与任务 新建 mongodump 任务');
    const warning=page.getByRole('dialog',{name:'离开当前编辑？',exact:true});
    await warning.getByRole('button',{name:accept?'放弃并查看':'继续编辑',exact:true}).click();
    if(!accept){assert(await member.isVisible());assert.equal(await member.getByLabel('密码',{exact:true}).inputValue(),'local-private-password');await count(2);}
   }
   await composer().waitFor();await count(1);assert(!JSON.stringify(await pending()).includes('local-private-password'));await closeTool();
  });
  if(desktop)await check('桌面退出逐项查看先取消退出再恢复编辑',async()=>{
   await desktop.application!.evaluate(({app})=>app.quit());
   const prompt=await desktop.promptPage('退出 DBForester？');
   await prompt.getByRole('button',{name:'查看 官方工具与任务 新建 mongodump 任务',exact:true}).waitFor();
   await prompt.screenshot({path:path.join(directory,surface+'-desktop-exit-items.png')});
   await desktop.dismissPrompt(prompt,'查看 官方工具与任务 新建 mongodump 任务');
   await composer().waitFor();await count(1);await closeTool();
   assert.equal((await page.evaluate(()=>(window as unknown as DW).dbForesterDesktop.getExitState())).request,null);
  });
  await check('退出登录逐项查看取消退出，确认退出才清除',async()=>{
   await logout();const dialog=page.getByRole('dialog',{name:'退出当前登录？',exact:true});
   await dialog.getByRole('button',{name:'查看 官方工具与任务 新建 mongodump 任务',exact:true}).click();await composer().waitFor();await closeTool();await count(1);
   await logout();await page.getByRole('dialog',{name:'退出当前登录？',exact:true}).getByRole('button',{name:'退出登录',exact:true}).click();
   await page.getByRole('heading',{name:'登录管理工作台',exact:true}).waitFor();await login();await count(0);
   assert.equal(await unloading(),false);if(web){assert.equal(await page.locator('.desktop-exit').count(),0);}
  });
  await check('权限变化清除失效作用域的提醒和定位',async()=>{
   await target();await editTool('{"gzip":true}');await closeTool();await count(1);
   await http.call('PUT','/api/connections/'+cid,{revision:(await http.call('GET','/api/connections')).connections.find((c:{id:string})=>c.id===cid).updated_at,name:'编辑连接 A',read_only:true,options:{}});
   await page.getByRole('button',{name:'刷新数据库与集合',exact:true}).click();await count(0);
   await page.getByText('只读保护',{exact:true}).first().waitFor();
   await http.call('PUT','/api/connections/'+cid,{revision:(await http.call('GET','/api/connections')).connections.find((c:{id:string})=>c.id===cid).updated_at,name:'编辑连接 A',read_only:false,options:{}});
   await page.getByRole('button',{name:'刷新数据库与集合',exact:true}).click();await count(0);
  });
  assert.deepEqual(errors,[]);
 }catch(e){records.push({surface,name:current,status:'failed',error:String(e),errors});process.exitCode=1;console.error(e);if(p&&!p.isClosed())await fs.writeFile(path.join(directory,surface+'-failure-state.json'),JSON.stringify(await p.evaluate(()=>({pending:document.documentElement.dataset.workspaceDrafts,text:document.body.innerText})),null,2));if(p&&!p.isClosed())await p.screenshot({path:path.join(directory,surface+'-failure.png')}).catch(()=>{});}
 finally{await desktop?.close().catch(e=>{console.error(e);process.exitCode=1;});await browser?.close();await web?.close();}
}
try{await inspect('web');if(!process.exitCode)await inspect('desktop');}
finally{
 await fixtures.close();const result={status:process.exitCode?'failed':'passed',directory,records,limits:['macOS/Linux 未实机验证','更新与原生兜底另由 desktop-exit-dialog.ts 验证，未执行安装包安装']};
 await fs.writeFile(path.join(directory,'result.json'),JSON.stringify(result,null,2));await fs.writeFile(path.join(root,'artifacts/exit-pending-edits/result.json'),JSON.stringify(result,null,2));console.log(directory);
}
