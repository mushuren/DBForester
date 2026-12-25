import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { Document } from 'mongodb';
import { connectionPath, createConnection, delay, directories, execute, fixtureConnection, Fixtures, HttpClient, port, root, Service, until } from './harness.js';

const folder=path.join(root,'artifacts/transaction-audit',String(Date.now()));
const binaries=await directories(), fixtures=new Fixtures(path.join(folder,'mongo'),binaries.mongo);
const service=new Service(path.join(folder,'instance'),binaries.tools,await port());
let browser:Pick<Browser,'newPage'|'close'>|undefined, page:Page|undefined;
const checks:string[]=[];
function passed(name:string){checks.push(name);console.log('PASS '+name);}
try {
  const replica=await fixtures.replica('transactionAudit',3);
  const records=replica.client.db('auditcheck').collection<{_id:number;body:string}>('books');
  await records.insertOne({_id:0,body:'initial'});
  await service.start();
  const api=new HttpClient(service.url), setup=await service.setup(api);
  const other=new HttpClient(service.url);
  await other.call('POST','/api/auth/login',{username:'acceptance-admin',password:setup.password});
  const cid=await createConnection(api,replica.uri,'审计验收');
  const prefix=connectionPath(cid);
  const audit=async()=> (await api.call('GET','/api/audit?limit=500')).records as Document[];
  const write=(context_id:string,id:number,client=api,status=200)=>execute(client,cid,'auditcheck',{
    insert:'books',documents:[{_id:id,body:'synthetic-private-field'}],
  },{context_id},status);
  const begin=async(id:number,client=api)=>{
    const {context_id}=await client.call('POST',prefix+'/contexts',{database:'auditcheck',kind:'transaction'});
    await write(context_id,id,client);
    const row=(await audit()).find(r=>r.action==='insert')!;
    assert(row.transaction_id && row.transaction_id!==context_id);
    assert.equal(row.collection_name,'books');
    assert.equal(row.affected_count,1);
    assert.equal(row.transaction_status,'active');
    assert.equal(await records.countDocuments({_id:id}),0);
    return {context_id,transaction_id:row.transaction_id as string,id};
  };
  type Transaction=Awaited<ReturnType<typeof begin>>;
  const act=(tx:Transaction,action:string,status=200)=>api.call('POST',prefix+'/contexts/'+tx.context_id+'/action',{action},status);
  const check=async(tx:Transaction,status:string,reason:string,count:number)=>{
    const rows=(await audit()).filter(r=>r.transaction_id===tx.transaction_id);
    assert.equal(rows.filter(r=>r.action==='transaction.start').length,1);
    assert.equal(rows.filter(r=>r.action==='transaction.end').length,1);
    assert.equal(rows.find(r=>r.action==='insert' && r.outcome==='succeeded')?.affected_count,1);
    assert(rows.every(r=>r.transaction_status===status && r.reason===reason));
    assert.equal(await records.countDocuments({_id:tx.id}),count);
    for (const value of [tx.context_id,setup.password,'synthetic-private-field',replica.uri])
      assert(!JSON.stringify(rows).includes(value));
  };
  const a=await begin(1),b=await begin(2,other);
  assert.notEqual(a.transaction_id,b.transaction_id);
  await other.call('POST','/api/auth/logout');
  await act(a,'commit');
  await check(a,'committed','explicit_commit',1);
  await check(b,'rolled_back','logout',0);
  const c=await begin(3);
  await act(c,'abort');
  await check(c,'rolled_back','explicit_abort',0);
  passed('BUG-013/014 同账号独立登录、退出清理、提交和主动回滚均与外部客户端一致');

  const d=await begin(4);
  assert.equal((await write(d.context_id,0,api,422)).error.details.writeErrors[0].code,11000);
  assert.equal((await act(d,'commit',503)).error.details.code,251);
  await check(d,'failed','explicit_commit',0);
  await write(d.context_id,40,api,404);
  assert.equal(await records.countDocuments({_id:40}),0);
  passed('BUG-001/014 重复键后提交明确失败，后续写入被拦截');

  const e=await begin(5);
  const admin=replica.client.db('admin');
  const point=await admin.command({
    configureFailPoint:'failCommand',mode:'alwaysOn',
    data:{failCommands:['commitTransaction'],appName:'DBForester',blockConnection:true,blockTimeMS:1300,closeConnection:true},
  });
  try {
    const commit=act(e,'commit',503);
    const queued=(async()=>{
      await admin.command({waitForFailPoint:'failCommand',timesEntered:Number(point.count)+1,maxTimeMS:15000});
      return write(e.context_id,50,api,409);
    })();
    const [failure,denied]=await Promise.all([commit,queued]);
    assert.equal(failure.outcome,'unknown');
    assert.equal(denied.error.code,'TRANSACTION_INACTIVE');
  } finally {
    await admin.command({configureFailPoint:'failCommand',mode:'off'});
  }
  const statuses=await api.call('GET',prefix+'/contexts');
  assert.equal(statuses.contexts.find((r:Document)=>r.id===e.context_id)?.transaction_state,'unknown');
  await write(e.context_id,51,api,409);
  await act(e,'close');
  await check(e,'unknown','explicit_commit',0);
  assert.equal(await records.countDocuments({_id:{$in:[50,51]}}),0);
  passed('BUG-001/014 提交连接中断、排队写入和刷新后写入均未落库，关闭仍为待核对');
  const f=await begin(6);
  await admin.command({configureFailPoint:'failCommand',mode:'alwaysOn',data:{
    failCommands:['commitTransaction'],appName:'DBForester',
    writeConcernError:{code:64,codeName:'WriteConcernFailed',errmsg:'simulated lost acknowledgement'},
  }});
  try {
    assert.equal((await act(f,'commit',503)).outcome,'unknown');
  } finally {
    await admin.command({configureFailPoint:'failCommand',mode:'off'});
  }
  await act(f,'close');
  await check(f,'unknown','explicit_commit',1);
  passed('BUG-014 提交已落库但确认失败，审计仍保留待核对');
  const g=await begin(7);
  const setReadOnly=async(read_only:boolean)=>{
    const row=(await api.call('GET','/api/connections')).connections.find((r:Document)=>r.id===cid);
    const saved=await api.call('PUT',prefix,{name:row.name,revision:row.updated_at,read_only,options:row.options});
    // Future fixture confirmations must use the new runtime revision.
    Object.assign(fixtureConnection(cid),saved.connection);
  };
  await setReadOnly(true);
  await check(g,'rolled_back','connection_changed',0);
  passed('BUG-014 连接配置失效自动回滚，与独立客户端一致');

  browser=service.desktop ? service.desktop.browser() : await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});
  const p=page=service.desktop?service.desktop.page!:await browser.newPage({viewport:{width:1480,height:940}});
  await p.goto(service.url);
  await p.getByLabel('用户名',{exact:true}).fill('acceptance-admin');
  await p.getByLabel('密码',{exact:true}).fill(setup.password);
  await p.getByRole('button',{name:/^登\s*录$/}).click();
  await p.getByRole('menuitem',{name:/操作审计/}).click();
  const row=(tx:Transaction)=>p.locator('tr.ant-table-row:visible').filter({hasText:tx.transaction_id.slice(0,8)}).filter({hasText:'insert'}).first();
  await row(g).getByText('已回滚').waitFor();
  await row(g).getByText('连接配置变更').waitFor();
  await row(g).getByText('auditcheck.books').waitFor();
  await row(g).getByText('已完成').waitFor();
  await row(f).getByText('待核对').waitFor();
  await p.locator('.ant-spin-blur:visible').waitFor({state:'hidden'});
  await p.screenshot({path:path.join(folder,'audit.png'),animations:'disabled'});
  passed('BUG-014 审计页面区分命令执行状态、事务结果和处置原因');

  if(process.env.VERIFY_IDLE==='1'){
    await setReadOnly(false);
    const idle=await begin(8);
    await delay(300100);
    await until(async()=>(await audit()).some(r=>r.transaction_id===idle.transaction_id && r.reason==='timeout'),50000);
    await check(idle,'rolled_back','timeout',0);
    passed('BUG-014 真实五分钟上下文超时回收并记录处置');
  }
} catch(error) {
  await page?.screenshot({path:path.join(folder,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,'checks.json'),JSON.stringify(checks,null,2));
  if(!service.desktop) await browser?.close();
  await service.close().finally(()=>fixtures.close());
  console.log(folder);
}
