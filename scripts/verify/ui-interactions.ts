import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { directories,Fixtures,Service,HttpClient,createConnection,port,root,until } from './harness.js';
import { BrowserJourney,type TestDocument } from './browser-journey.js';
import { verifyDialogs, verifyShortConfirm } from './dialogs.js';

const directory=path.join(root,'artifacts/ui-interactions',String(Date.now()));
fs.mkdirSync(directory,{recursive:true});
const binaries=await directories(),fixtures=new Fixtures(path.join(directory,'mongo'),binaries.mongo);
const service=new Service(path.join(directory,'instance'),binaries.tools,await port());
const records:{name:string;status:string;error?:string}[]=[];
let browser:Pick<Browser,'newPage'|'close'>|undefined,page:Page|undefined;
async function check(name:string,run:()=>Promise<void>){
 try{await run();records.push({name,status:'passed'});console.log('PASS '+name);if(!page!.isClosed())await page!.screenshot({path:path.join(directory,records.length+'.png'),fullPage:true});}
 catch(e){records.push({name,status:'failed',error:String(e)});throw e;}
}
try{
 const mongo=await fixtures.replica('ui_interactions');
 for(const db of ['ui_primary','ui_secondary']){
  await mongo.client.db(db).createCollection('records',{validator:{x:{$type:'int'}},validationLevel:'moderate',validationAction:'warn'});
  await mongo.client.db(db).collection<TestDocument>('records').insertMany(Array.from({length:135},(_,index)=>({_id:index+1,x:index+1})));
 }
 await service.start();const http=new HttpClient(service.url),setup=await service.setup(http);
 const cid=await createConnection(http,mongo.uri,'交互验收'),other=await createConnection(http,mongo.uri,'第二连接');
 browser=service.desktop?service.desktop.browser():await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});
 page=service.desktop?service.desktop.page!:await browser.newPage({viewport:{width:1440,height:1000}});
 const p=page,ui=new BrowserJourney(browser,p,service.url,mongo.client,mongo.client,{folder:directory,standalone:mongo.uri,replica:mongo.uri});
 ui.connectionId=cid;ui.replicaConnectionId=cid;ui.connectionName='交互验收';ui.db='ui_primary';ui.coll='records';
 async function login(){
  await p.getByLabel('用户名',{exact:true}).fill('acceptance-admin');
  await p.getByLabel('密码',{exact:true}).fill(setup.password);
  await p.getByRole('button',{name:/^登\s*录$/}).click();
  await p.getByRole('menuitem',{name:'文档工作台',exact:false}).waitFor();
 }
 async function selectConnection(name:string){
  await p.locator('.connection-selector .ant-select-selector').click();
  await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').getByText(name,{exact:true}).click();
 }
 async function chooseCommand(name:string){
  const toggle=p.getByRole('button',{name:/更换命令/});if(await toggle.isVisible())await toggle.click();
  await p.getByRole('textbox',{name:'搜索命令',exact:true}).fill(name);
  await p.locator('[data-command="'+name+'"]').click();
 }
 await check('登录页仅显示找回入口，限制与后果在流程内说明',async()=>{
  const resetStatusMatch=(url:URL)=>url.pathname==='/api/auth/reset-status';
  await p.route(resetStatusMatch,route=>route.fulfill({json:{allowed:false,reason:'请在部署主机本机打开此页面重置。'}}));
  await p.goto(service.url);await p.getByRole('heading',{name:'登录管理工作台'}).waitFor();
  assert.equal(await p.locator('[data-testid="reset-restriction"]').isVisible(),false);
  await p.getByRole('button',{name:'忘记密码？',exact:false}).click();
  await p.getByRole('dialog').locator('[data-testid="reset-restriction"]').waitFor();
  await p.getByRole('button',{name:'返回登录',exact:true}).click();
  await p.unroute(resetStatusMatch);
  await p.reload();
 });
 await p.goto(service.url);await login();
 await ui.selectResource('resource-database','ui_primary');await ui.selectResource('resource-collection','records');
 await check('应用内弹窗标题拖动保留编辑，确认框独立移动，右侧栏固定',()=>verifyDialogs(ui));
 await check('集合配置回填、差异提交并保留原有校验规则',async()=>{
  await ui.nav('数据库与集合','databases');
  await p.getByRole('tab',{name:'集合管理',exact:true}).click();
  await p.locator('.inline-json [data-json-token=key]').filter({hasText:'validationLevel'}).first().waitFor();
  await p.getByRole('button',{name:'验证 / 配置',exact:true}).click();
  const dialog=p.getByRole('dialog',{name:'修改集合配置'});
  await dialog.locator('summary').filter({hasText:'打开时的集合配置'}).click();
  await dialog.locator('.json-preview-text [data-json-token=string]').filter({hasText:'moderate'}).first().waitFor();
  await ui.edit('collMod 配置（保留未提供的现有选项）','{"validationLevel":"strict"}',dialog);
  await dialog.getByRole('button',{name:/^执\s*行$/}).click();await ui.confirm();await dialog.waitFor({state:'hidden'});
  const options=await mongo.client.db('ui_primary').collection('records').options();
  assert.deepEqual(options.validator,{x:{$type:'int'}});assert.equal(options.validationAction,'warn');assert.equal(options.validationLevel,'strict');
 });
 await check('全量删除范围确认、取消后结果与游标保留',async()=>{
  await ui.nav('文档工作台','documents');
  await p.getByRole('spinbutton',{name:'返回上限'}).fill('1');
  // The managed page contains at most 100 documents; 135 rows leave a live cursor.
  await p.getByRole('tab',{name:'聚合管道',exact:true}).click();await ui.edit('原生聚合阶段数组','[]');
  const run=()=>ui.response(()=>p.getByRole('button',{name:'运行查询',exact:false}).click(),r=>r.url().endsWith('/execute'));
  const previous=(await (await run()).json()).context_id;
  assert(previous);
  await p.locator('.dq-result-info').filter({hasText:'已加载 100 条'}).waitFor();
  await ui.response(()=>p.getByRole('tab',{name:'条件查询',exact:true}).click(),
    r=>r.url().endsWith('/contexts/'+previous+'/action')&&r.request().postDataJSON().action==='close');
  await p.getByText(/上次查询结果/).waitFor();
  // Cancelling deletion must preserve a live cursor for the current query.
  await p.getByRole('spinbutton',{name:'返回上限'}).fill('120');
  const current=(await (await run()).json()).context_id;
  assert(current && current!==previous);
  await p.getByText(/上次查询结果/).waitFor({state:'hidden'});
  await p.getByRole('combobox',{name:'每页文档数'}).press('ArrowDown');
        await p.locator('.ant-select-dropdown:visible').getByText('100 条 / 页',{exact:true}).click();
  const before=await p.locator('.dq-table').last().innerText();
  await p.getByRole('button',{name:'更多文档操作'}).click();
        await p.getByRole('menuitem',{name:'按筛选删除',exact:true}).click();
  const dialog=p.getByRole('dialog',{name:'删除全部文档',exact:true});
  await dialog.getByRole('checkbox',{name:'我已确认上述删除范围及不可撤销的后果'}).waitFor();
  if(!service.desktop)await verifyShortConfirm(dialog);
  await dialog.getByRole('textbox').fill('records');
  assert(await dialog.getByRole('button',{name:'删除全部文档',exact:true}).isDisabled());
  await dialog.getByRole('button',{name:/^取\s*消$/}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await p.locator('.dq-table').last().innerText(),before);
  const next=p.locator('.dq-panel:visible .dq-pager').getByRole('button').filter({hasText:/^下一页$/});
  await ui.response(()=>next.click(),
    r=>r.url().endsWith('/contexts/'+current+'/action')&&r.request().postDataJSON().action==='next');
  await p.getByText('第 101–120 条',{exact:true}).waitFor();
  assert.equal(await mongo.client.db('ui_primary').collection('records').countDocuments(),135);
 });
 await check('普通草稿跨页及跨资源恢复，索引错误在弹窗内显示',async()=>{
  await ui.edit('筛选条件','{"x":2}');await ui.nav('索引管理','indexes');await ui.nav('文档工作台','documents');
  await ui.selectResource('resource-database','ui_secondary');
  await ui.selectResource('resource-database','ui_primary');
  await ui.selectResource('resource-collection','records');
  const response=await ui.response(()=>p.getByRole('button',{name:'运行查询',exact:false}).click(),r=>r.url().endsWith('/execute'));
  assert.deepEqual(response.request().postDataJSON().command.filter,{x:2});
  await ui.nav('索引管理','indexes');await p.getByRole('button',{name:'创建索引',exact:false}).click();
  const dialog=p.getByRole('dialog',{name:'创建索引',exact:true});
  await dialog.getByRole('button',{name:/^创\s*建$/}).click();
  await dialog.getByRole('alert').filter({hasText:'请输入索引名称'}).waitFor();
  await dialog.getByRole('button',{name:/^取\s*消$/}).click();
 });
 await check('事务跨页与命令目录复用，取消连接切换保留资源',async()=>{
  await ui.nav('会话与订阅','sessions');const id=await ui.createContext('启动事务');
  await ui.edit('上下文命令','{"insert":"records","documents":[{"_id":9001,"x":9001}]}');
  await ui.sessionPane.getByRole('button',{name:/执\s*行$/}).click();await ui.confirm();
  await ui.nav('命令目录','catalog');await chooseCommand('aggregate');
  await ui.edit('命令参数 · Extended JSON','{"aggregate":"records","pipeline":[{"$count":"n"}],"cursor":{}}');
  await p.getByRole('combobox',{name:'执行上下文',exact:true}).fill(id);
  const counted=await ui.response(()=>p.getByRole('button',{name:'执行命令',exact:false}).click(),r=>r.url().endsWith('/execute'));
  assert.equal(Number((await counted.json()).result.documents[0].n.$numberInt),136);
  assert.equal(await mongo.client.db('ui_primary').collection('records').countDocuments(),135);
  await selectConnection('第二连接');
  const dialog=p.getByRole('dialog',{name:'切换连接？'});
  await dialog.getByRole('button',{name:'继续使用',exact:true}).click();
  assert((await http.call('GET','/api/connections/'+cid+'/contexts')).contexts.some((row:{id:string})=>row.id===id));
  await ui.nav('会话与订阅','sessions');await ui.contextAction('回滚事务','abort');
  assert.equal(await mongo.client.db('ui_primary').collection('records').countDocuments(),135);
 });
 await check('确认连接切换仅关闭本工作台资源',async()=>{
  const foreign=await http.call('POST','/api/connections/'+cid+'/contexts',{database:'ui_primary',kind:'session'});
  const owned=await ui.createContext('创建会话');
  await selectConnection('第二连接');await p.getByRole('dialog',{name:'切换连接？'}).getByRole('button',{name:'关闭上下文并切换',exact:true}).click();
  await until(async()=>await p.locator('.workspace-title').innerText()==='第二连接');
  const live=(await http.call('GET','/api/connections/'+cid+'/contexts')).contexts as {id:string}[];
  assert(live.some(c=>c.id===foreign.context_id));assert(!live.some(c=>c.id===owned));
  await http.call('POST','/api/connections/'+cid+'/contexts/'+foreign.context_id+'/action',{action:'close'});
  await selectConnection('交互验收');await ui.selectResource('resource-database','ui_primary');await ui.selectResource('resource-collection','records');
  assert(other!==cid);
 });
 await check(service.desktop?'桌面默认与最小窗口布局':'网页四种宽度的导航、命令选择与键盘关闭',async()=>{
  await ui.nav('命令目录','catalog');await chooseCommand('ping');
  for(const width of service.desktop?[1440,1000]:[1440,1100,768,390]){
   if(service.desktop)await service.desktop.application!.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(size.width,size.height),{width,height:width===1000?700:1000});
   else await p.setViewportSize({width,height:900});
   if(width<992){
    await p.getByRole('button',{name:'展开导航',exact:true}).click();
    await p.getByRole('dialog',{name:'工作台导航',exact:true}).waitFor();
    await p.keyboard.press('Escape');await p.getByRole('dialog',{name:'工作台导航',exact:true}).waitFor({state:'hidden'});
    await p.getByRole('button',{name:'展开导航',exact:true}).click();
    await p.locator('.mobile-navigation .ant-drawer-mask').click({position:{x:width-40,y:450}});await p.getByRole('dialog',{name:'工作台导航',exact:true}).waitFor({state:'hidden'});
    await chooseCommand('ping');
    assert.equal(await p.locator('.catalog-list-collapsed>.command-navigation').isVisible(),false);
   }
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
   await p.screenshot({path:path.join(directory,'layout-'+width+'.png'),fullPage:true});
  }
  if(service.desktop)await service.desktop.application!.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1440,1000));
  else await p.setViewportSize({width:1440,height:1000});
 });
 async function leavePendingToolEdit(){
  await ui.nav('官方工具与任务','tools');
  await p.getByRole('button',{name:'新建任务',exact:false}).click();
  await ui.edit('工具参数（JSON；原生命令行选项放在 native_options 对象中）','{"gzip":true}',ui.toolForm);
  await ui.toolForm.getByRole('button',{name:/^关\s*闭$/}).last().click();
  await ui.toolForm.waitFor({state:'hidden'});
  await p.locator('html[data-workspace-dirty="true"]').waitFor();
  await ui.nav('文档工作台','documents');
 }
 if(!service.desktop)await check('刷新前确认，取消保留草稿，确认刷新后不恢复草稿',async()=>{
  await ui.nav('文档工作台','documents');await ui.edit('筛选条件','{"x":2}');
  await leavePendingToolEdit();
  let pending=p.waitForEvent('dialog');
  await p.evaluate(()=>{setTimeout(()=>location.reload(),0);});
  const cancel=await pending;assert.equal(cancel.type(),'beforeunload');await cancel.dismiss();
  assert.equal(await p.evaluate(()=>document.documentElement.dataset.workspaceDirty),'true');
  pending=p.waitForEvent('dialog');
  await p.evaluate(()=>{setTimeout(()=>location.reload(),0);});
  const accept=await pending;const loaded=p.waitForEvent('domcontentloaded');await accept.accept();await loaded;
  await p.getByRole('menuitem',{name:'文档工作台',exact:false}).waitFor();
  await ui.selectResource('resource-database','ui_primary');await ui.selectResource('resource-collection','records');await ui.nav('文档工作台','documents');
  const clean=await ui.response(()=>p.getByRole('button',{name:'运行查询',exact:false}).click(),r=>r.url().endsWith('/execute'));
  assert.deepEqual(clean.request().postDataJSON().command.filter,{});
  await ui.edit('筛选条件','{"x":2}');
 });
 await check('退出取消保留草稿，重新登录后草稿清空',async()=>{
  await ui.nav('文档工作台','documents');
  await ui.edit('筛选条件','{"x":2}');
  await leavePendingToolEdit();
  await p.getByRole('button',{name:'acceptance-admin',exact:false}).click();await p.getByRole('menuitem',{name:'退出登录',exact:false}).click();
  const dialog=p.getByRole('dialog',{name:'退出当前登录？'});await dialog.getByRole('button',{name:'继续使用',exact:true}).click();
  const response=await ui.response(()=>p.getByRole('button',{name:'运行查询',exact:false}).click(),r=>r.url().endsWith('/execute'));
  assert.deepEqual(response.request().postDataJSON().command.filter,{x:2});
  await p.getByRole('button',{name:'acceptance-admin',exact:false}).click();await p.getByRole('menuitem',{name:'退出登录',exact:false}).click();
  await dialog.getByRole('button',{name:'退出登录',exact:true}).click();await p.getByRole('heading',{name:'登录管理工作台'}).waitFor();
  await login();await ui.selectResource('resource-database','ui_primary');await ui.selectResource('resource-collection','records');await ui.nav('文档工作台','documents');
  const clean=await ui.response(()=>p.getByRole('button',{name:'运行查询',exact:false}).click(),r=>r.url().endsWith('/execute'));
  assert.deepEqual(clean.request().postDataJSON().command.filter,{});
 });
 if(service.desktop)await check('桌面收起到托盘后保留，刷新和退出可取消，确认退出回滚事务并停止服务',async()=>{
  const desktop=service.desktop!,application=desktop.application!;
  await leavePendingToolEdit();
  await ui.nav('会话与订阅','sessions');const id=await ui.createContext('启动事务');
  await ui.edit('上下文命令','{"insert":"records","documents":[{"_id":9002,"x":9002}]}');
  await ui.sessionPane.getByRole('button',{name:/执\s*行$/}).click();await ui.confirm();
  await desktop.preferTray();
  await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await until(()=>application.evaluate(({BrowserWindow})=>!BrowserWindow.getAllWindows()[0].isVisible()));
  assert((await http.call('GET','/api/connections/'+cid+'/contexts')).contexts.some((c:{id:string})=>c.id===id));
  assert.equal(await mongo.client.db('ui_primary').collection('records').countDocuments({_id:9002} as never),0);
  await application.evaluate(({app,dialog})=>{
   const {tray}=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json')('./dist/desktop/desktop/main.js');
   tray.emit('double-click');
   (globalThis as any).uiReloadCount=0;
   dialog.showMessageBoxSync=()=>{(globalThis as any).uiReloadCount++;return 0;};
  });
  await p.evaluate(()=>{setTimeout(()=>location.reload(),0);});
  if(process.platform==='win32'){
   await desktop.dismissPrompt(await desktop.promptPage('离开当前工作区？'),'继续编辑');
   assert.equal(await application.evaluate(()=>(globalThis as any).uiReloadCount),0);
  }else await until(()=>application.evaluate(()=>(globalThis as any).uiReloadCount>0));
  assert.equal(await p.evaluate(()=>document.documentElement.dataset.workspaceDirty),'true');
  await application.evaluate(({app})=>app.quit());
  const prompt=await desktop.promptPage('退出 DBForester？');
  await until(()=>prompt.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='继续使用'));
  const impact=await prompt.evaluate(()=>document.querySelector<HTMLElement>('.desktop-exit-body')?.innerText??'');
  assert.match(impact,/待处理编辑将在退出后清空/);
  assert.match(impact,/未提交事务将回滚/);
  await prompt.keyboard.press('Enter').catch(error=>{if(!prompt.isClosed())throw error;});
  if(prompt===p)await until(()=>p.evaluate(()=>!document.querySelector('.desktop-exit-body')));
  else await until(async()=>prompt.isClosed());
  assert((await fetch(service.url+'/health')).ok);
  await application.evaluate(({BrowserWindow})=>{const window=BrowserWindow.getAllWindows()[0];window.setSize(1000,700);window.webContents.setZoomFactor(1.25);});
  // A hidden native title bar can expose the full 1000px client width: 1000 / 1.25 = 800.
  await until(()=>p.evaluate(()=>window.innerWidth<=800));
  const layout=await p.evaluate(()=>({viewport:window.innerWidth,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,actions:[...document.querySelectorAll('.section-actions button')].map(element=>{const r=element.getBoundingClientRect();return {text:element.textContent,left:r.left,right:r.right};})}));
  assert(layout.scroll<=layout.client+1);
  assert(layout.actions.every(action=>action.left>=0&&action.right<=layout.client+1),JSON.stringify(layout));
  fs.writeFileSync(path.join(directory,'desktop-1000-zoom125-layout.json'),JSON.stringify(layout,null,2));
  const capture=await application.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  fs.writeFileSync(path.join(directory,'desktop-1000-zoom125.png'),Buffer.from(capture,'base64'));
  await desktop.close();
  assert.equal(await mongo.client.db('ui_primary').collection('records').countDocuments({_id:9002} as never),0);
 });
 assert.deepEqual(ui.pageErrors,[]);
} catch(error){process.exitCode=1;console.error(error);await page?.screenshot({path:path.join(directory,'failure.png'),fullPage:true}).catch(()=>{});}
finally{await browser?.close();await service.close();await fixtures.close();fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify({records},null,2));console.log('验收记录：'+directory);}
