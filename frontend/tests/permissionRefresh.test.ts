import assert from 'node:assert/strict';
import test from 'node:test';
import { changesAuthorization } from '../../src/shared/permissions.ts';
import { api, clearReadSession, post } from '../../src/web/shared/api/api.ts';
import { reads } from '../../src/web/shared/api/queries.ts';
import { mutationAffects, ReadCache } from '../../src/web/shared/api/readCache.ts';
import { workspaceIdentity, editIdentity } from '../../src/web/shared/workspace/pageActivity.ts';

const path='/connections/c/permissions?database=lab&collection=a';
const scope='viewer';
test('UX-007 a projection cannot extend the server cache lifetime and idle targets are bounded',async()=>{
  let now=7,calls=0;
  const store=new ReadCache(async()=>({cache_for_ms:1000,revision:++calls}),()=>now);
  const off=store.subscribe(scope,path,()=>{});
  await store.ensure(scope,path);
  now+=990;
  assert.equal(store.remaining(scope,path),10);
  assert.equal(store.fresh(scope,path),true);
  now+=10;
  assert.equal(store.fresh(scope,path),false);
  await store.ensure(scope,path);
  assert.equal(calls,2);
  for(let i=0;i<100;i++)await store.ensure(scope,path+i);
  assert(store.size<=64);
  assert.equal(store.fresh(scope,path),true);
  off();
});
test('UX-007 role changes isolate reads and keep drafts and contexts with the same member and runtime',()=>{
  const user={id:'member',is_admin:false};
  const db={id:'abc',role:'editor',read_only:false,runtime_revision:2};
  const scope=editIdentity(user,db,'lab','a');
  assert.equal(scope,editIdentity(user,{...db,role:'reader'},'lab','a'));
  assert.notEqual(workspaceIdentity(user,db,'lab','a'),workspaceIdentity(user,{...db,role:'reader'},'lab','a'));
  assert.notEqual(scope,editIdentity({...user,id:'other'},db,'lab','a'));
  assert.notEqual(scope,editIdentity(user,{...db,runtime_revision:3},'lab','a'));
  assert.notEqual(scope,editIdentity(user,{...db,id:'other'},'lab','a'));
});
test('UX-007 invalidate only relevant projections on authentication and grant changes',()=>{
  for(const url of ['/connections/c/test','/connections/c/grants','/members/member',
    '/connections/c/principal-groups/plans/abc/execute','/connections/c','/connections/c/permissions'])
    assert(mutationAffects(url,path),url);
  for(const url of ['/connections/c/execute','/connections/x/permissions','/connections/c/contexts',
    '/connections/c/principal-groups/plans','/connections/c/files','/connections/d/grants','/connections/c/jobs'])
    assert.equal(mutationAffects(url,path),false,url);
  for(const name of ['grantRolesToRole','revokePrivilegesFromRole','createUser','updateUser','dropRole',
    'invalidateUserCache','dropAllRolesFromDatabase','dropAllUsersFromDatabase'])
    assert(changesAuthorization(name),name);
  for(const name of ['usersInfo','rolesInfo','find','connectionStatus'])assert(!changesAuthorization(name));
});
test('UX-007 raw commands, authorization failures and lost replies discard stale grants without replay',async t=>{
  clearReadSession();
  t.after(clearReadSession);
  let writes=0,mode='ok';
  t.mock.method(globalThis,'fetch',async (_url:string,options:RequestInit)=>{
    if(options.method==='POST'){
      writes++;
      if(mode==='network')throw Error('offline');
      if(mode==='denied')return Response.json({error:{code:'MONGODB_ERROR',message:'需要重新核对权限'}},{status:403});
    }
    return Response.json({});
  });
  const send=(name:string)=>post('/connections/c/execute',{database:'lab',command:{[name]:1}});
  const other=path.replace('/c/','/d/');
  await reads.ensure(scope,path);
  await reads.ensure(scope,other);
  await send('rolesInfo');await send('insert');
  assert(reads.fresh(scope,path));
  await send('grantRolesToUser');
  assert(!reads.fresh(scope,path));
  await reads.ensure(scope,path);
  mode='network';
  await assert.rejects(send('dropUser'),/offline/);
  assert(!reads.fresh(scope,path));
  await reads.ensure(scope,path);
  mode='denied';
  await assert.rejects(send('update'),/权限/);
  assert(!reads.fresh(scope,path));
  assert(reads.fresh(scope,other));
  assert.equal(writes,5);
  await api('/connections/c/databases');
  assert.equal(writes,5);
});
