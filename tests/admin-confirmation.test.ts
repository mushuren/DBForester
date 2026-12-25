import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './harness.js';
import { connectionReview, grantReview, memberReview, removeReview } from '../src/shared/admin-confirmation.js';
import { commandReview, responseFor } from '../src/shared/confirmation.js';

test('member promotion, reset, revocation and grant changes bind to the actual user and prior state', async t => {
  const f = await fixture(t), headers = f.headers(f.admin);
  const cid = f.connection(), c = f.app.store.access(f.admin.user,cid).connection;
  const password = 'temporary-regression', user = await f.app.auth.add('reader',password,false);
  const edit = (payload: Record<string,unknown>) => f.http.inject({method:'PUT',url:'/api/members/'+user.id,headers,payload});
  const promotion = {is_admin:true}, proof = responseFor(memberReview(user,promotion),user.username)!;
  assert.equal((await edit(promotion)).statusCode,409);
  assert.equal((await edit({...promotion,confirmation:{...proof,kind:'click'}})).statusCode,409);
  assert.equal((await edit({...promotion,confirmation:proof})).statusCode,200);
  assert.equal((await edit({...promotion,confirmation:proof})).statusCode,409);
  const admin=f.app.store.member(user.id)!;
  const revoke={is_admin:false,disabled:true}, rule=memberReview(admin,revoke);
  assert.equal(rule.level,'click');
  assert.equal((await edit({...revoke,confirmation:responseFor(rule)})).statusCode,200);
  const current=f.app.store.member(user.id)!;
  const reset={password:password+'-reset'}, resetRule=memberReview(current,reset);
  assert.equal(resetRule.expected,user.username);
  assert.equal((await edit({...reset,confirmation:responseFor(resetRule,c.name)})).statusCode,409);
  assert.equal((await edit({...reset,confirmation:responseFor(resetRule,user.username)})).statusCode,200);
  const grant=(role:string|null,confirmation:unknown)=>f.http.inject({method:'PUT',url:'/api/connections/'+cid+'/grants',headers,
    payload:{user_id:user.id,role,confirmation}});
  const reader=grantReview(c,current,null,'reader'), elevated=grantReview(c,current,null,'admin');
  assert.equal(reader.level,'click');
  assert.equal(elevated.expected,user.username);
  assert.equal((await grant('admin',responseFor(reader))).statusCode,409);
  assert.equal((await grant('reader',responseFor(reader))).statusCode,200);
  assert.equal((await grant('admin',responseFor(elevated,user.username))).statusCode,409);
  const correct=grantReview(c,current,'reader','admin');
  assert.equal((await grant('admin',responseFor(correct,user.username))).statusCode,200);
  assert.equal((await grant(null,responseFor(grantReview(c,current,'admin',null)))).statusCode,200);
  assert.equal(f.app.store.role(current,cid),undefined);
});

test('connection edits recheck revision, options and read-only protection before saving', async t=>{
  const f=await fixture(t), headers=f.headers(f.admin);
  const created=await f.http.inject({method:'POST',url:'/api/connections',headers,
    payload:{name:'office',uri:'mongodb://127.0.0.1:27017',read_only:true}});
  assert.equal(created.statusCode,200,created.body);
  const c=created.json().connection, url='/api/connections/'+c.id;
  const put=(payload:Record<string,unknown>)=>f.http.inject({method:'PUT',url,headers,payload});
  const edit={revision:c.updated_at,name:c.name,read_only:false}, rule=connectionReview(c,edit);
  assert.equal(connectionReview(c,{name:'new'}).level,'direct');
  assert.equal(connectionReview(c,{name:c.name,uri:'mongodb://other'}).level,'click');
  assert.equal(connectionReview(c,{name:c.name,options:{tls:true}}).level,'click');
  assert.equal(rule.level,'click');
  assert.equal((await put(edit)).statusCode,409);
  const confirmed={...edit,confirmation:responseFor(rule)};
  assert.equal((await put(confirmed)).statusCode,200);
  assert.equal((await put(confirmed)).json().error.code,'CONNECTION_CHANGED');
  const remove=await f.http.inject({method:'DELETE',url,headers,payload:{confirmation:responseFor(removeReview(c),c.name)}});
  assert.equal(remove.statusCode,409);
  assert.equal(f.app.connections.resolve(c.id).read_only,0);
});

test('raw command endpoint rejects old format, wrong object, missing scope and downgraded mode before dispatch',async t=>{
  const f=await fixture(t), headers=f.headers(f.admin), cid=f.connection('one','office');
  const c=f.app.store.access(f.admin.user,cid).connection;
  const request={database:'admin',command:{dropUser:'admin_literature'}};
  const post=(body:object,confirmation?:unknown)=>f.http.inject({method:'POST',headers,url:'/api/connections/'+cid+'/execute',payload:{...body,confirmation}});
  const rule=commandReview(c,request);
  assert.equal((await post(request)).json().error.code,'CONFIRMATION_REQUIRED');
  assert.ok([400,422].includes((await post(request,'office')).statusCode));
  for(const proof of [responseFor(rule,'office'),{kind:'click',target:rule.target},responseFor(rule,'admin_literature ')])
    assert.equal((await post(request,proof)).json().error.code,'CONFIRMATION_CHANGED');
  const drop={database:'admin',command:{drop:'entries'}};
  assert.equal((await post(drop,responseFor(commandReview(c,drop),'entries'))).statusCode,409);
});
