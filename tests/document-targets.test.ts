import { AppError } from '../src/core/errors.js';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { MongoClient } from 'mongodb';
import { commandReview, responseFor } from '../src/shared/confirmation.js';
import { fixture } from './harness.js';

async function setup(t: TestContext) {
  const f=await fixture(t), cid=f.connection(), url='/api/connections/'+cid;
  const second=await f.app.auth.login('admin','regression-password');
  const headers=f.headers(f.admin), other=f.headers(second);
  const writes:string[]=[];
  f.app.connections.get=async()=>({} as MongoClient);
  f.app.engine.execute=async(_client,_actor,_cid,db,cmd)=>{
    writes.push(db+'.'+Object.keys(cmd)[0]);
    return {result:{ok:1,n:1}};
  };
  const target=async(database='db',collection='books',revision?:string)=>{
    const query=new URLSearchParams({database,collection});
    if(revision)query.set('revision',revision);
    const response=await f.http.inject({method:'GET',url:url+'/document-target?'+query,headers});
    assert.equal(response.statusCode,revision?409:200,response.body);
    return response.json().revision as string;
  };
  const execute=(database:string,command:Record<string,unknown>,target_revision?:string,from=other)=>{
    const request={database,command,target_revision};
    const rule=commandReview({id:cid,name:'Test',updated_at:1},request);
    return f.http.inject({method:'POST',url:url+'/execute',headers:from,
      payload:{...request,confirmation:responseFor(rule,rule.expected,true)}});
  };
  const insert=(revision?:string,db='db',collection='books')=>execute(db,{insert:collection,documents:[{name:'draft'}]},revision,headers);
  return {f,writes,target,execute,insert};
}

test('BUG-005 a second login invalidates both namespaces and only the affected database, including a same-name recreation',async t=>{
  const {target,execute,insert,writes}=await setup(t);
  const old=await target(), elsewhere=await target('other'), dest=await target('db','renamed');
  assert.equal((await execute('admin',{renameCollection:'db.books',to:'db.renamed'})).statusCode,200);
  await target('db','books',old);
  assert.equal((await insert(old)).statusCode,409);
  assert.equal((await insert(dest,'db','renamed')).statusCode,409);
  assert.deepEqual(writes,['admin.renameCollection']);
  assert.equal((await insert(elsewhere,'other')).statusCode,200);
  assert.equal((await execute('db',{create:'books'})).statusCode,200);
  assert.equal((await insert(old)).statusCode,409);
  const current=await target();
  assert.equal((await insert(current)).statusCode,200);
  assert.equal((await execute('db',{drop:'books'})).statusCode,200);
  assert.equal((await insert(current)).statusCode,409);
  const next=await target();
  assert.equal((await execute('db',{dropDatabase:1})).statusCode,200);
  assert.equal((await insert(next)).statusCode,409);
  assert.equal((await insert(elsewhere,'other')).statusCode,200);
  assert.equal((await insert()).statusCode,200,'native requests retain their original semantics');
});

test('BUG-005 queued guarded writes recheck the revision after the structure change completes',async t=>{
  const {f,writes,target,execute,insert}=await setup(t);
  const before=await target();
  const original=f.app.engine.execute;
  let entered!:()=>void, release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const waiting=new Promise<void>(resolve=>{release=resolve;});
  f.app.engine.execute=async(...args)=>{
    if(args[4].drop){entered(); await waiting;}
    return original.apply(f.app.engine,args);
  };
  const ddl=execute('db',{drop:'books'}).then(r=>r);
  await started;
  const queued=insert(before).then(r=>r);
  await new Promise(resolve=>setImmediate(resolve));
  release();
  assert.equal((await ddl).statusCode,200);
  assert.equal((await queued).statusCode,409);
  assert.deepEqual(writes,['db.drop']);
});

test('BUG-005 aggregation destinations and stale revisions after a connection change are guarded too',async t=>{
  const {f,target,execute,insert}=await setup(t);
  const token=await target();
  assert.equal((await execute('other',{drop:'archive'})).statusCode,200);
  for (const stage of [{$out:{db:'other',coll:'archive'}},{$merge:{into:{db:'other',coll:'archive'}}}]) {
    assert.equal((await execute('db',{aggregate:'books',pipeline:[stage],cursor:{}},token)).statusCode,409);
  }
  f.app.store.run('UPDATE connections SET runtime_revision=7');
  assert.equal((await insert(token)).statusCode,409);
});

test('UX-016 full document reads must still match the reviewed collection revision',async t=>{
  const {target,execute,writes}=await setup(t);
  const revision=await target();
  const read={find:'books',filter:{_id:{$eq:1}},limit:2,singleBatch:true};
  assert.equal((await execute('db',read,revision)).statusCode,200);
  assert.equal((await execute('db',{drop:'books'})).statusCode,200);
  assert.equal((await execute('db',read,revision)).statusCode,409);
  assert.deepEqual(writes,['db.find','db.drop']);
});

test('BUG-005 a rejected drop keeps the tab valid, an ambiguous drop requires a new tab',async t=>{
  const {f,target,execute,insert}=await setup(t);
  const original=f.app.engine.execute, revision=await target();
  let uncertain=false;
  f.app.engine.execute=async(...args)=>{
    if(args[4].drop) throw new AppError(503,'TEST','test',uncertain?'unknown':'failed');
    return original.apply(f.app.engine,args);
  };
  assert.equal((await execute('db',{drop:'books'})).statusCode,503);
  assert.equal((await insert(revision)).statusCode,200);
  uncertain=true;
  assert.equal((await execute('db',{drop:'books'})).statusCode,503);
  assert.equal((await insert(revision)).statusCode,409);
  assert.equal((await insert(await target())).statusCode,200);
});
