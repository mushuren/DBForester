import assert from 'node:assert/strict';
import test from 'node:test';
import type { Document, MongoClient } from 'mongodb';
import { grantReview } from '../src/shared/admin-confirmation.js';
import { commandReview, responseFor } from '../src/shared/confirmation.js';
import { fixture } from './harness.js';

test('BUG-015 a platform administrator keeps inherited access when a direct grant changes or is revoked', async t=>{
  const f=await fixture(t),cid=f.connection(),admin=f.admin.user,headers=f.headers(f.admin);
  const url='/api/connections/'+cid+'/grants';
  const connection={id:cid,name:'Test',updated_at:1,read_only:false};
  const grants=async()=>(await f.http.inject({method:'GET',url,headers})).json();
  const row=async()=>{
    const data=await grants();
    assert(Array.isArray(data.effective_grants));
    return data.effective_grants.find((r:Document)=>r.user_id===admin.id);
  };
  for (const role of ['reader',null] as const) {
    const review=grantReview(connection,admin,role?null:'reader',role);
    assert.match(review.detail!,/平台管理员/);
    assert.match(review.detail!,/连接管理员/);
    const result=await f.http.inject({method:'PUT',url,headers,
      payload:{user_id:admin.id,role,confirmation:responseFor(review)}});
    assert.equal(result.statusCode,200,result.body);
    const current=await row();
    assert.equal(current.direct_role,role);
    assert.equal(current.inherited_role,'admin');
    assert.equal(current.source,'platform_admin');
    assert.equal(current.effective_role,'admin');
    assert.equal(current.can_write,true);
    assert.equal((await grants()).grants.length,role?1:0);
    assert.equal(f.app.store.access(admin,cid,'admin').role,'admin');
  }
  f.app.store.run('UPDATE connections SET read_only=1 WHERE id=?',cid);
  const ro=await row();
  assert.equal(ro.effective_role,'admin');
  assert.equal(ro.read_only,true);
  assert.equal(ro.can_write,false);
  const review=grantReview({...connection,read_only:true},admin,null,'editor');
  assert.match(review.detail!,/只读保护/);
});

test('BUG-015 displayed effective roles match real document-write checks, including disabled members and protection',async t=>{
  const f=await fixture(t),cid=f.connection(),url='/api/connections/'+cid;
  const grantHeaders=f.headers(f.admin),connection={id:cid,name:'Test',updated_at:1};
  const user=await f.app.auth.add('tester','regression-password',false);
  const session=await f.app.auth.login('tester','regression-password');
  let sent=0;
  f.app.connections.get=async()=>({db:()=>({command:async()=>{sent++;return {ok:1,n:1};}})}) as unknown as MongoClient;
  const req={database:'library',command:{insert:'books',documents:[{title:'grant test'}]}};
  const write=()=>f.http.inject({method:'POST',url:url+'/execute',headers:f.headers(session),
    payload:{...req,confirmation:responseFor(commandReview(connection,req))}});
  const effective=async()=>{
    const response=await f.http.inject({method:'GET',url:url+'/grants',headers:grantHeaders});
    assert.equal(response.statusCode,200);
    const data=response.json();
    assert(Array.isArray(data.effective_grants));
    return data.effective_grants.find((r:Document)=>r.user_id===user.id);
  };
  assert.equal((await f.http.inject({method:'GET',url:url+'/grants',headers:f.headers(session)})).statusCode,403);
  for(const role of ['reader','editor','admin',null] as const){
    f.app.store.run('DELETE FROM grants WHERE user_id=?',user.id);
    if(role) f.app.store.run('INSERT INTO grants VALUES(?,?,?)',cid,user.id,role);
    for(const protectedConnection of [false,true]){
      f.app.store.run('UPDATE connections SET read_only=? WHERE id=?',Number(protectedConnection),cid);
      const row=await effective();
      assert.equal(row.direct_role,role);
      assert.equal(row.inherited_role,null);
      assert.equal(row.source,role?'direct':'none');
      assert.equal(row.effective_role,role);
      const allowed=!!role&&role!=='reader'&&!protectedConnection;
      assert.equal(row.can_write,allowed);
      assert.equal(row.read_only,protectedConnection);
      const before=sent, response=await write();
      assert.equal(response.statusCode,allowed?200:role?403:404,response.body);
      assert.equal(sent-before,Number(allowed));
    }
  }
  f.app.store.run('UPDATE members SET disabled=1,is_admin=1 WHERE id=?',user.id);
  const disabled=await effective();
  assert.equal(disabled.effective_role,null);
  assert.equal(disabled.can_write,false);
  assert.equal(disabled.disabled,true);
  assert.equal((await write()).statusCode,401);
});
