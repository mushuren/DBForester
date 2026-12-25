import assert from 'node:assert/strict';
import test from 'node:test';
import type { MongoClient } from 'mongodb';
import { fixture } from './harness.js';
import { Store } from '../src/core/store.js';
import { targetAddress } from '../src/core/connections.js';
import { connectionReview } from '../src/shared/admin-confirmation.js';
import { responseFor, transactionReview } from '../src/shared/confirmation.js';

test('BUG-004 unchanged input and rename preserve runtime identity and transactions, connection edits are still revision checked',async t=>{
  const f=await fixture(t),headers=f.headers(f.admin);
  const c=(await f.http.inject({method:'POST',url:'/api/connections',headers,payload:{name:'office',uri:'mongodb://127.0.0.1:27017',options:{tls:false}}})).json().connection;
  const url='/api/connections/'+c.id;
  const edit=(payload:Record<string,unknown>)=>f.http.inject({method:'PUT',url,headers,payload});
  const engine=f.app.engine;
  let aborts=0,commits=0;
  const client={startSession:()=>{let live=false;return {
    startTransaction:()=>{live=true;},inTransaction:()=>live,
    abortTransaction:async()=>{live=false;aborts++;},commitTransaction:async()=>{live=false;commits++;},endSession:async()=>{},
  };}} as unknown as MongoClient;
  const open=async(actor:string)=>(await engine.create(client,actor,c.id,'db','transaction')).context_id;
  const ours=await open(f.admin.user.id);
  await open('other');
  const form={name:'office',revision:c.updated_at,options:{tls:false}};
  const same=await edit(form);
  assert.equal(same.statusCode,200);
  assert.equal(same.json().connection.updated_at,c.updated_at);
  const environment={name:'生产',color:'red'};
  const tagged=await edit({...form,environment});
  const label=tagged.json().connection;
  assert.deepEqual(label.environment,environment);
  assert.equal(label.runtime_revision,c.runtime_revision);
  assert.notEqual(label.updated_at,c.updated_at);
  const renamed=await edit({...form,name:'office B',revision:label.updated_at});
  assert.equal(renamed.statusCode,200,renamed.body);
  const next=renamed.json().connection;
  assert.deepEqual(next.environment,environment);
  assert.notEqual(next.updated_at,c.updated_at);
  assert.equal(next.runtime_revision,c.updated_at);
  assert.equal((await edit(form)).statusCode,409);
  assert.equal(aborts,0);
  const committed=await f.http.inject({method:'POST',url:url+'/contexts/'+ours+'/action',headers,
    payload:{action:'commit',confirmation:responseFor(transactionReview(c,ours,'commit'))}});
  assert.equal(committed.statusCode,200,committed.body);
  assert.equal(commits,1);
  const real={name:next.name,revision:next.updated_at,read_only:true};
  assert.equal((await edit(real)).statusCode,409);
  assert.equal(aborts,0);
  const changed=await edit({...real,confirmation:responseFor(connectionReview(next,real))});
  assert.equal(changed.statusCode,200,changed.body);
  assert.equal(aborts,1);
  assert.notEqual(changed.json().connection.runtime_revision,c.updated_at);
});

test('UX-010 labels are shared, edits are platform-only, addresses omit all authentication data',async t=>{
  const f=await fixture(t),url='/api/connections',admin=f.headers(f.admin);
  const environment={name:'数据分析',color:'purple'};
  const form={name:'office',environment,uri:'mongodb://a:27019,b:27020/private?replicaSet=lab',
    options:{auth:{username:'sensitive-user',password:'secret-password'},authSource:'private'}};
  const create=(data:unknown)=>f.http.inject({method:'POST',url,headers:admin,payload:data as object});
  const c=(await create(form)).json().connection;
  assert.deepEqual(c.environment,environment);
  assert.equal(c.target_address,'a:27019,b:27020');
  assert.equal(c.options.auth.password,'***');
  assert.notEqual((await create(form)).json().connection.id,c.id);
  for(const value of [{...environment,name:'  '},{...environment,color:'url(red)'},{...environment,name:'ab\u202ecd'}])
    assert.ok((await create({...form,environment:value})).statusCode>=400);
  const user=await f.app.auth.add('member','regression-password',false);
  const headers=f.headers(await f.app.auth.login('member','regression-password'));
  f.app.store.run('INSERT INTO grants VALUES(?,?,?)',c.id,user.id,'admin');
  const response=await f.http.inject({method:'GET',url,headers});
  assert.doesNotMatch(response.body,/sensitive-user|secret-password|private|replicaSet/);
  assert.deepEqual(response.json().connections[0].environment,environment);
  const clear={method:'PUT' as const,url:url+'/'+c.id,payload:{name:c.name,revision:c.updated_at,environment:null}};
  assert.equal((await f.http.inject({...clear,headers})).statusCode,403);
  assert.equal((await f.http.inject({...clear,headers:admin})).json().connection.environment,null);
  assert.equal(targetAddress('mongodb+srv://user:p%40ss@cluster.example.org/admin?authSource=secret'),'SRV cluster.example.org');
  assert.equal(targetAddress('mongodb://user:p%3Ass@[::1]:27017/db'),'[::1]:27017');
});

test('UX-010 pre-label SQLite rows survive upgrade and repeated startup',async t=>{
  const f=await fixture(t),cid=f.connection(),store=f.app.store;
  store.db.exec('ALTER TABLE connections DROP COLUMN environment_name; ALTER TABLE connections DROP COLUMN environment_color');
  for(let i=0;i<2;i++){
    const upgraded=new Store(f.dataDir,store.state<string>('instance_id')!);
    try {
      assert.deepEqual(upgraded.get('SELECT name,environment_name,environment_color FROM connections WHERE id=?',cid),
        {name:'Test',environment_name:null,environment_color:null});
    } finally { upgraded.close(); }
  }
});
