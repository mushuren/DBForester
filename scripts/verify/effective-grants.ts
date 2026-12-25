import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Document } from 'mongodb';
import { chromium, type Browser, type Page } from 'playwright';
import { connectionPath, createConnection, directories, execute, Fixtures, HttpClient, port, root, Service } from './harness.js';

const folder=path.join(root,'artifacts/effective-grants',String(Date.now()));
const binaries=await directories(), fixtures=new Fixtures(path.join(folder,'mongo'),binaries.mongo);
const service=new Service(path.join(folder,'instance'),binaries.tools,await port());
let browser:Pick<Browser,'newPage'|'close'>|undefined, page:Page|undefined;
const checks:string[]=[];
function passed(name:string){checks.push(name);console.log('PASS '+name);}

try {
  const mongo=await fixtures.standalone();
  const records=mongo.client.db('permissions').collection<{_id:string}>('books');
  await records.insertOne({_id:'seed'});
  await service.start();
  const api=new HttpClient(service.url), setup=await service.setup(api);
  const writable=await createConnection(api,mongo.uri,'可写验收');
  const readonly=await createConnection(api,mongo.uri,'只读验收',true);
  const rootUser=(await api.call('GET','/api/auth/me')).user;
  const rows=async(cid:string)=>(await api.call('GET',connectionPath(cid)+'/grants')).effective_grants as Document[];
  const who=async(cid:string,id:string)=>(await rows(cid)).find(r=>r.user_id===id)!;
  const grant=(cid:string,user_id:string,role:string|null)=>api.call('PUT',connectionPath(cid)+'/grants',{user_id,role});
  async function add(name:string,role:string){
    const {member}=await api.call('POST','/api/members',{username:name,password:setup.password});
    const actor=new HttpClient(service.url);
    await actor.call('POST','/api/auth/login',{username:name,password:setup.password});
    for(const cid of [writable,readonly]){
      await grant(cid,member.id,role);
      const row=await who(cid,member.id);
      assert.equal(row.direct_role,role);
      assert.equal(row.effective_role,role);
      assert.equal(row.inherited_role,null);
      const allowed=role!=='reader'&&cid===writable;
      assert.equal(row.can_write,allowed);
      const _id=name+(cid===writable?'-rw':'-ro');
      await execute(actor,cid,'permissions',{insert:'books',documents:[{_id}]},{},allowed?200:403);
      assert.equal(await records.countDocuments({_id}),allowed?1:0);
    }
    await actor.call('GET',connectionPath(writable)+'/grants',undefined,403);
    return {member,actor};
  }
  const reader=await add('audit-reader','reader');
  await add('audit-editor','editor');
  await add('audit-admin','admin');
  await grant(readonly,rootUser.id,'reader');
  await execute(api,readonly,'permissions',{insert:'books',documents:[{_id:'protected-root'}]},{},403);
  assert.equal(await records.countDocuments({_id:'protected-root'}),0);
  passed('BUG-015 三种直接角色和平台管理员在两个连接的写入能力均与实际落库一致');

  browser=service.desktop?service.desktop.browser():await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});
  const p=page=service.desktop?service.desktop.page!:await browser.newPage({viewport:{width:1480,height:940}});
  p.setDefaultTimeout(16000);
  await p.goto(service.url);
  await p.getByLabel('用户名',{exact:true}).fill('acceptance-admin');
  await p.getByLabel('密码',{exact:true}).fill(setup.password);
  await p.getByRole('button',{name:/^登\s*录$/}).click();
  await p.getByRole('menuitem',{name:/团队与授权/}).click();
  await p.getByRole('tab',{name:'连接授权',exact:true}).click();
  const area=p.getByRole('tabpanel',{name:'连接授权',exact:true});
  const row=(name:string)=>area.getByRole('row').filter({hasText:name});
  const adminRow=row('acceptance-admin');
  const choose=async(index:number,value:string)=>{
    await area.locator('.ant-select-selector').nth(index).click();
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option-content').filter({hasText:value}).click();
  };
  const checkRow=async(name:string,expected:string[])=>{
    const cells=row(name).locator('td');
    await cells.nth(4).filter({hasText:expected[3]}).waitFor();
    assert.deepEqual((await cells.allInnerTexts()).slice(1,5).map(v=>v.trim()),expected);
  };
  await adminRow.getByText('平台管理员').waitFor();
  await checkRow('acceptance-admin',['无','平台管理员','连接管理员','允许']);
  await checkRow('audit-reader',['只读','—','只读','无权限']);
  await checkRow('audit-editor',['数据编辑','—','数据编辑','允许']);
  await checkRow('audit-admin',['连接管理员','—','连接管理员','允许']);
  await choose(1,'acceptance-admin');
  const confirm=p.locator('.ant-modal-confirm:visible');
  const apply=async(label:string)=>{
    await confirm.getByText(/平台管理员身份仍拥有连接管理员权限/).waitFor();
    const [updated]=await Promise.all([
      p.waitForResponse(r=>r.url().endsWith('/grants')&&r.request().method()==='GET'),
      confirm.getByRole('button',{name:label,exact:true}).click(),
    ]);
    assert.equal(updated.status(),200);
    await confirm.waitFor({state:'hidden'});
  };
  await area.getByRole('button',{name:'保存授权'}).click();
  await apply('保存授权');
  await adminRow.getByText('只读',{exact:true}).waitFor();
  await checkRow('acceptance-admin',['只读','平台管理员','连接管理员','允许']);
  await execute(api,writable,'permissions',{insert:'books',documents:[{_id:'inherited'}]});
  assert.equal(await records.countDocuments({_id:'inherited'}),1);
  await p.screenshot({path:path.join(folder,'inherited.png'),animations:'disabled'});
  await adminRow.getByRole('button',{name:/撤\s*销/}).click();
  await apply('撤销授权');
  await adminRow.getByText('无',{exact:true}).waitFor();
  await checkRow('acceptance-admin',['无','平台管理员','连接管理员','允许']);
  assert.equal((await who(writable,rootUser.id)).effective_role,'admin');
  await execute(api,writable,'permissions',{insert:'books',documents:[{_id:'after-revoke'}]});
  assert.equal(await records.countDocuments({_id:'after-revoke'}),1);
  passed('BUG-015 管理员添加只读直接授权再撤销，确认框、授权表和实际生效角色一致');

  await row('audit-reader').getByRole('button',{name:/撤\s*销/}).click();
  await confirm.getByRole('button',{name:'撤销授权',exact:true}).click();
  await row('audit-reader').waitFor({state:'hidden'});
  await execute(reader.actor,writable,'permissions',{find:'books',filter:{}},{},404);
  assert.equal((await who(writable,reader.member.id)).effective_role,null);
  await choose(0,'只读验收');
  await area.getByText(/此连接已开启只读保护/).waitFor();
  await checkRow('acceptance-admin',['只读','平台管理员','连接管理员','只读保护']);
  await checkRow('audit-editor',['数据编辑','—','数据编辑','只读保护']);
  await adminRow.getByRole('button',{name:/撤\s*销/}).click();
  await confirm.getByText(/连接已开启只读保护/).waitFor();
  await apply('撤销授权');
  await adminRow.getByText('无',{exact:true}).waitFor();
  await p.screenshot({path:path.join(folder,'readonly.png'),animations:'disabled'});
  assert.equal(await records.countDocuments(),5);
  passed('BUG-015 普通成员撤销即失去访问权，连接只读保护覆盖继承权限');
} catch(error) {
  await page?.screenshot({path:path.join(folder,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,'checks.json'),JSON.stringify(checks,null,2));
  if(!service.desktop)await browser?.close();
  await service.close().finally(()=>fixtures.close());
  console.log(folder);
}
