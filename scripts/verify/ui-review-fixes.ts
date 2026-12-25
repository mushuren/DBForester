import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium, type Browser, type Page } from 'playwright';
import { Fixtures,Service,HttpClient,createConnection,port,root,until } from './harness.js';
import { DesktopRuntime } from './desktop-runtime.js';
import { BrowserJourney } from './browser-journey.js';

const directory=path.join(root,'artifacts/ui-review-fixes','run-'+Date.now());
await fs.mkdir(directory,{recursive:true});
const fixtures=new Fixtures(path.join(directory,'mongo'),path.join(root,'.runtime/mongodb-win32-x86_64-windows-8.0.38/bin'));
const records:{surface:string;name:string;status:string;screenshot?:string;error?:string}[]=[];
let mongo:Awaited<ReturnType<Fixtures['standalone']>>;
async function inspect(surface:'web'|'desktop'){
 const service=surface==='web'?new Service(path.join(directory,'web-data'),path.join(root,'.runtime/desktop/win32-x64/database-tools/bin'),await port(),'web'):undefined;
 const packaged=process.env.DESKTOP_EXECUTABLE;
 const desktop=surface==='desktop'?new DesktopRuntime(path.join(directory,'desktop-home'),packaged||createRequire(import.meta.url)('electron'),[...(packaged?[]:[root]),'--force-device-scale-factor=1']):undefined;
 let browser:Browser|undefined,page:Page|undefined;
 try{
  if(service){await service.start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:1000}});}
  else page=await desktop!.start();
  const p=page; p.setDefaultTimeout(15000);
  const url=service?.url??desktop!.url,http=new HttpClient(url);
  const errors:string[]=[];p.on('pageerror',e=>errors.push(e.message));
  const password='Review-'+randomBytes(16).toString('hex');
  const instance=JSON.parse(await fs.readFile(service?path.join(service.directory,'instance.json'):path.join(desktop!.home,'data/instance.json'),'utf8'));
  await check('auth-version-initialization',async()=>{
   await p.goto(url+'/#setup_token='+instance.bootstrapToken);await p.getByRole('heading',{name:'创建管理员',exact:true}).waitFor();
   await p.getByText('MongoDB 工作台',{exact:true}).waitFor();
  });
  await http.call('POST','/api/auth/setup',{username:'acceptance-admin',password,setup_token:instance.bootstrapToken});
  await http.call('POST','/api/auth/login',{username:'acceptance-admin',password});
  const cid=await createConnection(http,mongo.uri,'UI 验收连接');
  await createConnection(http,mongo.uri,'UI 只读连接',true);
  const sourceCid=await createConnection(http,mongo.uri,'UI 备份源');
  const ui=new BrowserJourney(browser??desktop!.browser(),p,url,mongo.client,mongo.client,{folder:directory,standalone:mongo.uri,replica:mongo.uri},desktop?.download.bind(desktop));
  ui.connectionId=cid;ui.connectionName='UI 验收连接';ui.db='ui_review';ui.coll='orders';
  async function shot(name:string,full=true){
   // Resizing or zooming can detach an animation while its finished promise is pending.
   // Observe the current document on each frame and bound both waits, including desktop.
   await p.waitForFunction(()=>document.getAnimations().every(animation=>
     animation.playState!=='running'||animation.effect?.getTiming().iterations===Infinity),
     undefined,{timeout:10000});
   const filename=surface+'-'+name+'.png',target=path.join(directory,filename);
   await p.screenshot({path:target,fullPage:!desktop&&full,animations:'disabled',timeout:15000});
   return filename;
  }
  async function check(name:string,action:()=>Promise<void>){
   if(process.argv[3]&&!new RegExp(process.argv[3]).test(name))return;
   if(process.argv[2]==='presentation'&&!/^(gridfs|audit|catalog|tools-state|tools-status)/.test(name))return;
   if(process.argv[2]==='layout'&&!/^(tools-drawer|documents|layout|versions)/.test(name))return;
   try{await action();records.push({surface,name,status:'passed',screenshot:await shot(name)});console.log('PASS '+surface+' '+name);}
   catch(error){
     records.push({surface,name,status:'failed',error:String(error)});
     console.error('FAIL '+surface+' '+name,error);
     if(!p.isClosed()){
       const snapshot=await p.locator('body').ariaSnapshot({timeout:5000}).catch(()=>undefined);
       if(snapshot)await fs.writeFile(path.join(directory,surface+'-'+name+'-failure.txt'),snapshot);
       await shot(name+'-failure').catch(()=>{});
     }
     throw error;
   }
  }
  await p.goto(url);
  await check('auth-version-login',async()=>{
   await p.getByRole('heading',{name:'登录管理工作台',exact:true}).waitFor();
   await p.getByText('MongoDB 工作台',{exact:true}).waitFor();await p.getByText('独立部署 · 原生能力',{exact:true}).waitFor();
  });
  await p.getByLabel('用户名',{exact:true}).fill('acceptance-admin');await p.getByLabel('密码',{exact:true}).fill(password);
  await p.getByRole('button',{name:/^登\s*录$/}).click();
  await p.getByRole('menuitem',{name:'实例概览',exact:false}).waitFor();
  await ui.selectResource('resource-database','ui_review');await ui.selectResource('resource-collection','orders');
  const panel=p.locator('[data-workspace-page="indexes"]:not([hidden])');
  const table=panel.locator('.ant-table');
  const loadButton=panel.locator('.page-heading button').filter({hasText:/加载索引|刷新索引/});
  const names=()=>table.locator('tbody tr.ant-table-row').allTextContents();
  async function load(){await ui.response(()=>loadButton.click(),r=>r.url().endsWith('/execute'));await panel.getByRole('cell',{name:'status_created_at',exact:true}).waitFor();}
  async function confirmAction(action:()=>Promise<unknown>){await action();await ui.confirm();await until(async()=>!await loadButton.isDisabled()&&!await panel.locator('button.ant-btn-loading').count());}

  await check('indexes-diagnostics',async()=>{
   await ui.nav('索引管理','indexes');await panel.getByRole('cell',{name:'status_created_at',exact:true}).waitFor();assert.equal((await names()).length,2);
   await ui.response(()=>p.getByRole('button',{name:'索引使用统计',exact:true}).click(),r=>r.url().endsWith('/execute'));assert.equal((await names()).length,2);
   await confirmAction(()=>p.getByRole('button',{name:'验证集合与索引',exact:true}).click());
   assert.equal((await names()).length,2);assert.equal((await mongo.client.db('ui_review').collection('orders').indexes()).length,2);
  });
  await check('indexes-mutations',async()=>{
   await p.getByRole('button',{name:'创建索引',exact:false}).click();
   const dialog=p.getByRole('dialog',{name:'创建索引',exact:true});
   await dialog.getByLabel('索引名称',{exact:true}).fill('ui_amount');
   await ui.edit('索引键（支持复合、文本、地理位置、哈希等原生类型）','{"amount":1}',dialog);
   await confirmAction(()=>dialog.getByRole('button',{name:/^创\s*建$/}).click());await dialog.waitFor({state:'hidden'});
   const row=table.getByRole('row').filter({has:p.getByRole('cell',{name:'ui_amount',exact:true})});
   await row.waitFor();
   await confirmAction(()=>row.getByRole('button',{name:/^隐\s*藏$/}).click());await row.getByRole('button',{name:/^显\s*示$/}).waitFor();
   await confirmAction(()=>row.getByRole('button',{name:/^显\s*示$/}).click());await row.getByRole('button',{name:/^隐\s*藏$/}).waitFor();
   await confirmAction(()=>row.getByRole('button',{name:/^删\s*除$/}).click());await row.waitFor({state:'hidden'});
   assert.equal((await names()).length,2);
  });
  await check('indexes-refresh-failure',async()=>{
   await p.route('**/api/connections/*/execute',async route=>{
    if(route.request().postDataJSON()?.command?.listIndexes)await route.fulfill({status:503,json:{error:{code:'TEST_UNAVAILABLE',message:'隔离验收：模拟列表刷新失败'}}});
    else await route.continue();
   });
   try{await loadButton.click();await panel.getByRole('alert').filter({hasText:'索引列表加载失败'}).waitFor();assert.equal((await names()).length,2);}
   finally{await p.unroute('**/api/connections/*/execute');}
   await load();assert.equal(await panel.getByRole('alert').count(),0);
  });
  await check('indexes-resource-isolation',async()=>{
   let release!:()=>void,arrived!:()=>void;
   const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>arrived=resolve);
   await p.route('**/api/connections/*/execute',async route=>{
    if(route.request().postDataJSON()?.command?.listIndexes==='orders'){
     const response=await route.fetch();arrived();await gate;await route.fulfill({response});
    }else await route.continue();
   });
   try{
    await loadButton.click();await started;
    await ui.selectResource('resource-collection','customers');release();await p.unrouteAll({behavior:'wait'});
    await table.getByRole('cell',{name:'_id_',exact:true}).waitFor();assert.equal(await table.getByRole('cell',{name:'status_created_at',exact:true}).count(),0);
   }finally{release();await p.unrouteAll({behavior:'wait'});}
   await ui.selectResource('resource-collection','orders');await panel.getByRole('cell',{name:'status_created_at',exact:true}).waitFor();
  });
  await check('member-validation',async()=>{
   await ui.nav('团队与授权');await p.getByRole('button',{name:'添加成员',exact:false}).click();
   const dialog=p.getByRole('dialog',{name:'添加后台成员',exact:true});let submitted=0;
   const watch=(request:import('playwright').Request)=>{if(request.method()==='POST'&&request.url().endsWith('/api/members'))submitted++;};
   p.on('request',watch);
   try{
    await dialog.getByRole('button',{name:/保\s*存/}).click();await dialog.getByText('请输入用户名',{exact:true}).waitFor();
    assert.equal(await dialog.locator('.ant-alert').count(),0);assert(await dialog.getByLabel('用户名',{exact:true}).evaluate(e=>e===document.activeElement));assert.equal(submitted,0);
    await dialog.getByLabel('用户名',{exact:true}).fill('review-member');await dialog.getByLabel('密码',{exact:true}).fill('short');
    await dialog.getByRole('button',{name:/保\s*存/}).click();await dialog.getByText('至少 12 个字符',{exact:true}).waitFor();assert.equal(submitted,0);
    await dialog.getByLabel('密码',{exact:true}).fill('Member-'+randomBytes(16).toString('hex'));
    await p.route('**/api/members',route=>route.request().method()==='POST'?route.fulfill({status:409,json:{error:{code:'TEST_MEMBER_EXISTS',message:'用户名已存在'}}}):route.continue());
    await dialog.getByRole('button',{name:/保\s*存/}).click();await dialog.getByRole('alert').filter({hasText:'用户名已存在'}).waitFor();
    assert.equal(await dialog.getByLabel('用户名',{exact:true}).inputValue(),'review-member');
    await p.unroute('**/api/members');
    await dialog.getByRole('button',{name:/保\s*存/}).click();await dialog.waitFor({state:'hidden'});
    assert.equal(submitted,2);await p.getByRole('cell',{name:'review-member',exact:true}).waitFor();
   }finally{p.off('request',watch);await p.unroute('**/api/members');}
  });

  await check('gridfs-display-download-delete',async()=>{
   await ui.nav('GridFS 文件','gridfs');
   const pane=p.locator('[data-workspace-page="gridfs"]:not([hidden])'),bytes=Buffer.from('隔离 UI 文件验收\n'.repeat(120)),filename=surface+'-display.txt';
   await ui.response(async()=>{await pane.locator('input[type="file"]').setInputFiles({name:filename,mimeType:'text/plain',buffer:bytes});await p.getByRole('dialog',{name:'上传文件'}).getByRole('button',{name:'上传文件'}).click();},r=>r.url().includes('/gridfs?')&&r.request().method()==='POST');
   const row=pane.getByRole('row').filter({has:p.getByRole('cell',{name:filename,exact:true})});await row.waitFor();
   const text=await row.innerText();assert.match(text,/KiB/);assert(!text.includes('$number'));assert(!text.includes('$date'));assert.match(text,/\d{4}\/\d{2}\/\d{2}/);
   assert.equal(await row.locator('[title="'+bytes.length+' 字节"]').count(),1);
   const target=path.join(directory,surface+'-gridfs-download.txt');
   await ui.saveDownload(()=>row.getByRole('link',{name:'下载',exact:true}).click(),target);assert.deepEqual(await fs.readFile(target),bytes);
   await row.locator('.ant-table-row-expand-icon').click();await pane.getByRole('group',{name:'文件原始信息',exact:true}).waitFor();
   await shot('gridfs-formatted');
   await row.getByRole('button',{name:/删\s*除/}).click();
   const dialog=p.getByRole('dialog',{name:'删除文件',exact:true});await dialog.getByRole('textbox').fill(filename);
   await dialog.getByRole('button',{name:/删\s*除/}).click();await row.waitFor({state:'hidden'});
  });
  await check('audit-names-status-fallback',async()=>{
   await ui.nav('操作审计');
   const table=p.locator('.workspace-content .ant-table');
   await table.getByText('acceptance-admin',{exact:true}).first().waitFor();
   await table.getByText('UI 验收连接',{exact:true}).first().waitFor();
   assert.equal(await table.locator('.ant-tag[data-state="succeeded"]').first().innerText(),'已完成');
   await shot('audit-readable');
   await p.route('**/api/audit?paged=*',route=>route.fulfill({json:{records:[{id:999,actor_id:'missing-member',connection_id:'deleted-connection',action:'future.operation',outcome:'future_state',created_at:1796956000}]}}));
   try{
    await p.locator('.page-heading button:visible').filter({hasText:'刷新'}).click();
    await table.getByText('missing-member',{exact:true}).waitFor();await table.getByText('deleted-connection',{exact:true}).waitFor();
    assert.equal(await table.locator('.ant-tag').innerText(),'future_state');await table.getByText('future.operation',{exact:true}).waitFor();
   }finally{await p.unroute('**/api/audit?paged=*');}
   await p.locator('.page-heading button:visible').filter({hasText:'刷新'}).click();await table.getByText('acceptance-admin',{exact:true}).first().waitFor();
  });
  await check('catalog-verification-copy',async()=>{
   await ui.nav('命令目录','catalog');await p.getByRole('textbox',{name:'搜索命令',exact:true}).fill('ping');await p.locator('[data-command="ping"]').click();
   await p.getByRole('button',{name:/说\s*明/}).click();
   const dialog=p.getByRole('dialog',{name:'ping · 命令说明',exact:true});await dialog.waitFor();
   await dialog.getByText('尚未逐项实测',{exact:true}).waitFor();assert(!(await dialog.innerText()).includes('TS implementation'));
   await dialog.locator('summary').filter({hasText:'真实环境验证记录'}).click();await dialog.getByText('服务器版本',{exact:true}).waitFor();
   await shot('catalog-reference');await dialog.locator('.ant-modal-close').click();await dialog.waitFor({state:'hidden'});
  });
  await check('tools-state',async()=>{
   const value=await http.call('POST','/api/connections/'+cid+'/jobs',{tool:'mongoexport',database:'ui_review',collection:'orders',options:{},timeout_seconds:60});
   const job=value.job??value;ui.lastJob=job.id;
   await until(async()=>{const value=await http.call('GET','/api/connections/'+cid+'/jobs/'+job.id);return (value.job??value).state==='succeeded';},30000);
   await ui.nav('官方工具与任务','tools');await p.getByRole('button',{name:job.id,exact:true}).click();await ui.terminalTool('succeeded');
   assert.equal(await p.locator('.ant-descriptions .ant-tag[data-state="succeeded"]').innerText(),'已完成');
  });

  await check('tools-status',async()=>{
   await ui.nav('官方工具与任务','tools');
   const panel=ui.toolsPane.locator('.tool-status'),summary=panel.locator('summary');
   const refresh=ui.toolsPane.getByRole('button',{name:'刷新工具状态'});
   const rows=panel.locator('tbody tr.ant-table-row');
   const palette={
    green:['rgb(8, 102, 83)','rgb(234, 247, 241)'],
    red:['rgb(180, 35, 24)','rgb(255, 241, 240)'],
    orange:['rgb(153, 83, 0)','rgb(255, 247, 230)'],
    blue:['rgb(36, 85, 140)','rgb(238, 246, 255)'],
   };
   async function badge(parent:import('playwright').Locator,label:string,colors:string[]){
    const tag=parent.locator('.ant-tag').filter({hasText:label});
    await tag.waitFor();
    assert.equal(await tag.innerText(),label);
    assert.equal(await tag.locator('svg').count(),1);
    assert.deepEqual(await tag.evaluate(async el=>{
     await Promise.all(el.getAnimations().map(animation=>animation.finished.catch(()=>{})));
     return [getComputedStyle(el).color,getComputedStyle(el).backgroundColor];
    }),colors);
   }
   await badge(summary,'8 / 8 可用',palette.green);
   await summary.click();
   await rows.last().waitFor();
   const missing=(await rows.locator('td:first-child').allInnerTexts()).map(name=>({
    name,version:'100.20.1',available:false,unavailable_reason:'未找到可执行工具，请检查工具目录或 PATH。',
   }));
   assert.equal(missing.length,8);
   let data:unknown[]=missing,fail='',release:()=>void=()=>{};
   const gate=new Promise<void>(resolve=>{release=resolve;});
   const path='**/api/tools*';
   await p.route(path,async route=>{
    await gate;
    const forced=new URL(route.request().url()).searchParams.has('refresh');
    if(fail===(forced?'refresh':'read'))return route.fulfill({status:503,json:{error:{message:'工具检测服务暂不可用'}}});
    await route.fulfill({json:{tools:data}});
   });
   try{
    await refresh.click();
    await badge(summary,'正在检测',palette.blue);
    release();
    await badge(summary,'0 / 8 可用',palette.red);
    await badge(rows.first(),'不可用',palette.red);
    assert.equal(await rows.getByText('未检测到',{exact:true}).count(),8);
    assert.equal(await rows.first().getByText('未检测到').evaluate(el=>getComputedStyle(el).color),palette.red[0]);
    const note=rows.first().getByText(missing[0].unavailable_reason);
    assert.equal(await note.evaluate(el=>getComputedStyle(el).color),'rgb(71, 84, 103)');
    await shot('tools-missing');
    data=missing.map(({name,version},i)=>i<5?{name,version,available:true,installed_version:i===1?'100.19.0':version}:
     {...missing[i],unavailable_reason:i===5?'工具版本检测超时。':i===6?'工具版本无法识别。':missing[i].unavailable_reason});
    await refresh.click();
    await badge(summary,'5 / 8 可用',palette.orange);
    await badge(rows.nth(1).locator('td').nth(1),'可用',palette.green);
    await badge(rows.nth(1).locator('td').nth(2),'100.19.0',palette.orange);
    await panel.getByText('工具版本检测超时。').waitFor();
    await panel.getByText('工具版本无法识别。').waitFor();
    await shot('tools-mixed');
    for(fail of ['refresh','read']){
     await refresh.click();
     await badge(summary,'检测失败',palette.red);
     await panel.getByRole('alert').filter({hasText:'上次检测结果'}).waitFor();
     assert.equal(await rows.count(),8);
     assert.match(await rows.nth(1).innerText(),/100\.19\.0/);
    }
    await shot('tools-stale');
    fail='';data=[];
    await refresh.click();
    await summary.getByText('暂无检测结果').waitFor();
    assert.equal(await panel.getByRole('alert').count(),0);
    assert.equal(await rows.count(),0);
   }finally{release();await p.unroute(path);}
   await refresh.click();
   await badge(summary,'8 / 8 可用',palette.green);
   await shot('tools-ready');
   await summary.click();
  });

  const optionLabel='工具参数（JSON；原生命令行选项放在 native_options 对象中）';
  async function closeComposer(){
   await ui.toolForm.locator('.ant-drawer-close').click();await ui.toolForm.waitFor({state:'hidden'});
  }
  async function resize(width:number,height:number){
   if(desktop)await desktop.application!.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(size.width,size.height),{width,height});
   else await p.setViewportSize({width,height});
   await until(()=>p.evaluate(expected=>window.innerWidth===expected,width));
   await until(async()=>await p.getByRole('button',{name:'展开导航',exact:true}).isVisible()===(width<992));
  }
  await check('tools-drawer-draft-and-submit',async()=>{
   await ui.nav('官方工具与任务','tools');await ui.chooseTool('mongoexport');
   await until(async()=>!await ui.toolForm.getByRole('button',{name:'预览并运行',exact:false}).isDisabled());
   await ui.toolForm.locator('.field-pair input').nth(0).fill('ui_review');await ui.toolForm.locator('.field-pair input').nth(1).fill('orders');
   await ui.edit(optionLabel,'{"query":{"status":"paid"}}',ui.toolForm);
   await closeComposer();await ui.chooseTool('mongoexport');
   assert.match(await ui.toolForm.getByRole('group',{name:optionLabel,exact:true}).innerText(),/paid/);
   assert.equal(await ui.toolForm.locator('.field-pair input').nth(0).inputValue(),'ui_review');
   let submitted=0;
   const watch=(request:import('playwright').Request)=>{if(request.method()==='POST'&&request.url().endsWith('/jobs'))submitted++;};p.on('request',watch);
   try{
    await ui.edit(optionLabel,'{invalid',ui.toolForm);await ui.toolForm.getByRole('button',{name:'预览并运行',exact:false}).click();
    await ui.toolForm.getByRole('alert').filter({hasText:'格式无效'}).waitFor();assert.equal(submitted,0);
    await ui.edit(optionLabel,'{"query":{"status":"paid"}}',ui.toolForm);
    await ui.toolForm.getByRole('button',{name:'预览并运行',exact:false}).click();
    const confirm=p.getByRole('dialog',{name:'开始导出',exact:true});await confirm.waitFor();
    await confirm.getByRole('button',{name:/取\s*消/}).click();await confirm.waitFor({state:'hidden'});
    assert.equal(submitted,0);assert(await ui.toolForm.isVisible());
    await ui.submitTool('mongoexport');await ui.toolForm.waitFor({state:'hidden'});await until(()=>p.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='任务详情'));assert.equal(submitted,1);await ui.terminalTool('succeeded');
   }finally{p.off('request',watch);}
   await ui.chooseTool('mongostat');
   assert.equal(await ui.toolForm.locator('.field-pair input').nth(0).inputValue(),'');
   assert.equal(await ui.toolForm.locator('.field-pair input').nth(1).inputValue(),'');
   await ui.toolForm.locator('.tool-reference summary').first().click();
   await ui.toolForm.getByRole('row').filter({has:p.getByText('rowcount',{exact:true})}).getByRole('button',{name:/加\s*入/}).click();
   assert.match(await ui.toolForm.getByRole('group',{name:optionLabel,exact:true}).innerText(),/rowcount/);
   await closeComposer();await ui.chooseTool('mongoexport');
   assert.match(await ui.toolForm.getByRole('group',{name:optionLabel,exact:true}).innerText(),/paid/);
   const sourceValue=await http.call('POST','/api/connections/'+sourceCid+'/jobs',{tool:'mongoexport',database:'ui_review',collection:'orders',options:{},timeout_seconds:60});
   const sourceJob=sourceValue.job??sourceValue;
   await until(async()=>{const value=await http.call('GET','/api/connections/'+sourceCid+'/jobs/'+sourceJob.id);return (value.job??value).state==='succeeded';},30000);
   await ui.toolForm.locator('.tool-file-copy summary').click();
   const copy=ui.toolForm.locator('.tool-file-copy');
   await copy.locator('.ant-select-selector').nth(0).click();await p.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'UI 备份源'}).click();
   await until(async()=>await copy.locator('.ant-select-selector').nth(1).innerText()==='源连接的文件 / 任务产物');
   await copy.locator('.ant-select-selector').nth(1).click();await p.locator('.ant-select-dropdown .ant-select-item-option-content').filter({hasText:'export.json'}).click();
   const copied=await ui.response(()=>copy.getByRole('button',{name:'复制到当前连接',exact:false}).click(),r=>r.url().endsWith('/files/copy')&&r.request().method()==='POST');
   assert.equal(copied.status(),200);
   await until(async()=>await ui.toolForm.getByPlaceholder('输入文件 ID（用于恢复、导入、BSON 转换）').inputValue()===(await copied.json()).id);
   await ui.toolForm.locator('.field-stack .ant-tag-close-icon').click();
   await shot('tools-drawer');await closeComposer();
   await ui.selectResource('resource-collection','customers');await ui.chooseTool('mongoexport');
   assert.equal(await ui.toolForm.locator('.field-pair input').nth(1).inputValue(),'customers');
   assert(!(await ui.toolForm.getByRole('group',{name:optionLabel,exact:true}).innerText()).includes('paid'));
   await closeComposer();await ui.selectResource('resource-collection','orders');await ui.chooseTool('mongoexport');
   assert.match(await ui.toolForm.getByRole('group',{name:optionLabel,exact:true}).innerText(),/paid/);await closeComposer();
  });
  await check('documents-responsive-query',async()=>{
   await resize(1440,1000);await ui.nav('文档工作台','documents');
   await ui.edit('筛选条件','{"status":"paid"}');const toggle=p.getByRole('button',{name:/更多选项/});await toggle.click();await ui.edit('投影','{"order_no":1,"_id":0}');await ui.edit('排序','{"amount":-1}');
   await resize(surface==='web'?390:1000,surface==='web'?844:700);
   const pane=p.locator('[data-workspace-page="documents"]:not([hidden])'),advanced=pane.locator('.dq-advanced');
   await toggle.click();assert.equal(await toggle.getAttribute('aria-expanded'),'false');
   assert.match(await toggle.innerText(),/投影.*排序/);
   await p.evaluate(()=>window.scrollTo(0,0));
   const button=pane.getByRole('button',{name:'运行查询',exact:false});
   const box=await button.boundingBox();assert(box&&box.y>=0&&box.y+box.height<=await p.evaluate(()=>window.innerHeight));
   const response=await ui.response(()=>button.click(),r=>r.url().endsWith('/execute'));
   assert.deepEqual(response.request().postDataJSON().command.projection,{order_no:1,_id:0});
   assert.deepEqual(response.request().postDataJSON().command.sort,{amount:-1});
   const body=await response.json();assert.equal(body.result.documents[0].order_no,'ORDER-11');assert.equal(body.result.documents[0]._id,undefined);
   await shot('documents-query-narrow');
   await toggle.click();await ui.edit('投影','{invalid',advanced);await toggle.click();
   await button.click();await until(async()=>await toggle.getAttribute('aria-expanded')==='true');
   await pane.getByRole('alert').filter({hasText:'投影 格式无效'}).waitFor();
   await until(()=>advanced.getByRole('group',{name:'投影'}).evaluate(el=>el.contains(document.activeElement)));
   await ui.edit('投影','{"order_no":1,"_id":0}',advanced);
   let deletes=0;const watch=(request:import('playwright').Request)=>{if(request.url().endsWith('/execute')&&request.postDataJSON()?.command?.delete)deletes++;};
   p.on('request',watch);
   try{
    await pane.getByRole('button',{name:'更多文档操作'}).click();await p.getByRole('menuitem',{name:'按筛选删除',exact:true}).click();
    const dialog=p.getByRole('dialog').filter({has:p.locator('.confirm-content')});await dialog.waitFor();await dialog.getByRole('button',{name:/取\s*消/}).click();
    await dialog.waitFor({state:'hidden'});assert.equal(deletes,0);
   }finally{p.off('request',watch);}
   await resize(1440,1000);await until(async()=>(await pane.getByRole('group',{name:'排序',exact:true}).innerText()).includes('amount'));
  });
  await check('layout-tools-and-navigation',async()=>{
   for(const [width,height]of surface==='web'?[[1440,1000],[390,844]]:[[1440,1000],[1000,700]]){
    await resize(width,height);await ui.nav('官方工具与任务','tools');await p.evaluate(()=>window.scrollTo(0,0));
    const create=p.getByRole('button',{name:'新建任务',exact:false});const box=await create.boundingBox();assert(box&&box.y>=0&&box.y+box.height<=height);
    await shot('tools-page-'+width,false);await ui.chooseTool('mongoexport');
    const footer=ui.toolForm.getByRole('button',{name:'预览并运行',exact:false});const b=await footer.boundingBox();
    assert(b&&b.y>=0&&b.y+b.height<=await p.evaluate(()=>window.innerHeight));
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
    assert(await ui.toolForm.evaluate(e=>{const rect=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+1&&rect.left>=0&&rect.right<=document.documentElement.clientWidth+1;}));
    await shot('tools-drawer-'+width,false);
    if(width===1440){
     await ui.toolForm.getByRole('button',{name:'展开编辑 '+optionLabel,exact:true}).click();
     await p.getByRole('dialog',{name:optionLabel,exact:true}).waitFor();
     await p.keyboard.press('Escape');await p.getByRole('dialog',{name:optionLabel,exact:true}).waitFor({state:'hidden'});
     assert(await ui.toolForm.isVisible());
    }
    await closeComposer();
   }
   if(desktop){
    await desktop.application!.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await until(()=>p.evaluate(()=>window.innerWidth===800));await until(()=>p.getByRole('button',{name:'展开导航',exact:true}).isVisible());
    await ui.nav('官方工具与任务','tools');await ui.chooseTool('mongoexport');
    const b=await ui.toolForm.getByRole('button',{name:'预览并运行',exact:false}).boundingBox();
    assert(b&&b.y>=0&&b.y+b.height<=await p.evaluate(()=>window.innerHeight));
    assert(await ui.toolForm.evaluate(e=>{const rect=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+1&&rect.left>=0&&rect.right<=document.documentElement.clientWidth+1;}));
    await shot('tools-drawer-zoom125',false);await closeComposer();
    await desktop.application!.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
   }
   await resize(1440,1000);
  });
  await check('versions-and-readonly',async()=>{
   await ui.nav('实例概览','overview');
   const version=(await mongo.client.db('admin').command({buildInfo:1})).version;
   await p.locator('[data-workspace-page="overview"]').getByText(version,{exact:true}).waitFor();
   await p.getByText('MongoDB 工作台',{exact:true}).waitFor();
   if(desktop){
    await p.getByRole('menubar',{name:'桌面菜单'}).getByRole('menuitem',{name:'关于',exact:true}).click();
    const dialog=p.getByRole('dialog').filter({hasText:'DBForester'});await dialog.waitFor();
    assert((await dialog.innerText()).includes(JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).version));
    await shot('desktop-about');await dialog.locator('.ant-modal-close').click();await dialog.waitFor({state:'hidden'});
   }
   await p.locator('.connection-selector .ant-select-selector').click();await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden):visible').getByText('UI 只读连接',{exact:true}).click();
   await ui.selectResource('resource-database','ui_review');await ui.selectResource('resource-collection','orders');await ui.nav('文档工作台','documents');
   const pane=p.locator('[data-workspace-page="documents"]:not([hidden])');await pane.getByRole('button',{name:'更多文档操作'}).click();assert(await p.getByRole('menuitem',{name:'按筛选删除',exact:true}).isDisabled());assert(await p.getByRole('menuitem',{name:'按筛选批量更新',exact:true}).isDisabled());await p.locator('.workspace-header').click({position:{x:2,y:2}});assert(!await pane.getByRole('button',{name:'运行查询',exact:false}).isDisabled());
  });
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await service?.close();await desktop?.close();}
}
try{
 mongo=await fixtures.standalone();
 const db=mongo.client.db('ui_review');await db.collection('orders').insertMany(Array.from({length:12},(_,i)=>({order_no:'ORDER-'+i,amount:i*10,status:i%2?'paid':'pending',created_at:new Date('2026-12-01T02:00:00Z')})));
 await db.collection('orders').createIndex({status:1,created_at:-1},{name:'status_created_at'});await db.collection('customers').insertOne({name:'隔离样例'});
 for(const surface of ['web','desktop'] as const)await inspect(surface);
}catch(error){process.exitCode=1;console.error(error);}
finally{await fixtures.close();await fs.writeFile(path.join(directory,'result.json'),JSON.stringify({section:process.argv[2]||'all',filter:process.argv[3]||null,records},null,2));console.log('RESULT '+directory);}
