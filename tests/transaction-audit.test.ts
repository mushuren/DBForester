import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs/promises';
import Database from 'better-sqlite3';
import type { MongoClient, Document } from 'mongodb';
import { Engine } from '../src/core/engine.js';
import { Store } from '../src/core/store.js';
import { AppError } from '../src/core/errors.js';
import { commandReview, responseFor, transactionReview } from '../src/shared/confirmation.js';
import { fixture } from './harness.js';

test('BUG-014 audit links commands to final decisions without persisting session IDs or documents',async t=>{
  const f=await fixture(t),cid=f.connection(),headers=f.headers(f.admin),actor=f.admin.user.id;
  const url='/api/connections/'+cid, connection={id:cid,name:'Test',updated_at:1};
  let fail:'unknown'|'failed'|undefined;
  const client={
    startSession:()=>{
      let open=false;
      return {
        startTransaction(){open=true;},inTransaction:()=>open,
        commitTransaction:async()=>{open=false;if(fail)throw new AppError(503,'TEST','test',fail);},
        abortTransaction:async()=>{open=false;},endSession:async()=>{},
      };
    },
    db:()=>({command:async()=>({ok:1,n:1})}),
  } as unknown as MongoClient;
  f.app.connections.get=async()=>client;
  const engine=f.app.engine;
  const start=async()=>{
    const {context_id}=await engine.create(client,actor,cid,'library','transaction');
    const req={database:'library',command:{insert:'books',documents:[{body:'business-secret',password:'test-secret'}]},context_id};
    const response=await f.http.inject({method:'POST',url:url+'/execute',headers,payload:{
      ...req,confirmation:responseFor(commandReview(connection,req)),
    }});
    assert.equal(response.statusCode,200,response.body);
    return context_id as string;
  };
  const action=(id:string,action:string)=>f.http.inject({method:'POST',url:url+'/contexts/'+id+'/action',headers,
    payload:{action,confirmation:responseFor(transactionReview(connection,id,action))}});
  const list=async()=>(await f.http.inject({method:'GET',url:'/api/audit',headers})).json().records as Document[];
  const a=await start(),b=await start();
  const [second,first]=(await list()).filter(e=>e.action==='insert');
  assert(first.transaction_id && second.transaction_id && first.transaction_id!==second.transaction_id);
  assert.equal(first.collection_name,'books');
  assert.equal(first.affected_count,1);
  assert.equal(first.transaction_status,'active');
  assert.equal((await action(b,'abort')).statusCode,200);
  assert.equal((await action(a,'commit')).statusCode,200);
  const c=await start();
  fail='unknown';
  assert.equal((await action(c,'commit')).statusCode,503);
  const pending=(await list()).find(e=>e.action==='insert')!.transaction_id;
  await action(c,'close');
  const d=await start();
  fail='failed';
  assert.equal((await action(d,'commit')).statusCode,503);
  await start();
  await engine.invalidate(cid);
  const rows=await list();
  const final=(id:string)=>rows.filter(e=>e.transaction_id===id && e.action==='transaction.end');
  assert.equal(final(first.transaction_id)[0].transaction_status,'committed');
  assert.equal(final(second.transaction_id)[0].transaction_status,'rolled_back');
  assert.equal(final(pending).length,1);
  assert.equal(final(pending)[0].transaction_status,'unknown');
  assert.equal(final(pending)[0].outcome,'unknown');
  assert(rows.some(e=>e.action==='transaction.end' && e.transaction_status==='failed'));
  assert(rows.some(e=>e.action==='transaction.end' && e.reason==='connection_changed' && e.transaction_status==='rolled_back'));
  for (const item of rows.filter(e=>e.action==='insert')) {
    assert.equal(item.transaction_status,final(item.transaction_id)[0].transaction_status);
    assert.equal(item.outcome,'succeeded');
  }
  const raw=JSON.stringify(f.app.store.all('SELECT * FROM audit'));
  for(const value of [a,b,c,d,'business-secret','test-secret',f.admin.secret])assert(!raw.includes(value));
});

test('BUG-014 legacy audit remains readable, interrupted transactions are marked unknown only once',async t=>{
  const root=path.resolve('out/regression');
  await fs.mkdir(root,{recursive:true});
  const dir=await fs.mkdtemp(path.join(root,'audit-upgrade-'));
  let store:Store|undefined;
  t.after(async()=>{
    store?.close();
    if(path.dirname(dir)===root)await fs.rm(dir,{recursive:true,force:true});
  });
  const db=new Database(path.join(dir,'dbforester.sqlite3'));
  db.exec(`CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_id TEXT,connection_id TEXT,action TEXT NOT NULL,database_name TEXT,outcome TEXT NOT NULL,created_at REAL NOT NULL);
    INSERT INTO audit(actor_id,connection_id,action,database_name,outcome,created_at) VALUES('a','c','insert','db','succeeded',42)`);
  db.close();
  store=new Store(dir,'instance');
  assert.deepEqual(store.get('SELECT created_at,outcome,transaction_id FROM audit WHERE id=1'),{created_at:42,outcome:'succeeded',transaction_id:null});
  store.audit('a','c','transaction.start','db','succeeded',{transaction_id:'interrupted'});
  for(let i=0;i<2;i++){
    store.close();
    store=new Store(dir,'instance');
    store.recoverTransactions();
  }
  const rows=store.all("SELECT transaction_id,outcome,reason FROM audit WHERE action='transaction.end'");
  assert.deepEqual(rows,[{transaction_id:'interrupted',outcome:'unknown',reason:'restart'}]);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM audit')!.n,3);
});

test('BUG-014 uncertain write cursor continuation stays unknown through cleanup and rejects later writes', async()=>{
  const events:Document[]=[];
  const engine=new Engine({audit(actor,cid,action,db,outcome,fields){events.push({action,outcome,...fields});}});
  let active=false,steps=0,dispatched=0;
  const client={
    startSession:()=>({
      startTransaction(){active=true;},inTransaction:()=>active,
      abortTransaction:async()=>{active=false;},endSession:async()=>{},
    }),
    db:()=>({
      runCursorCommand:()=>({
        next:async()=>{if(steps>=100)throw new AppError(503,'UNSURE','test','unknown');return {ok:1,idx:steps++};},
        closed:false,close:async()=>{},
      }),
      command:async()=>{dispatched++;return {ok:1,n:1};},
    }),
  } as unknown as MongoClient;
  try {
    const {context_id}=await engine.create(client,'a','c','admin','transaction');
    const id=engine.transactionId('a','c',context_id);
    assert(id);
    assert.equal(engine.transactionId('other','c',context_id),undefined);
    assert.equal(engine.transactionId('a','other',context_id),undefined);
    const first=await engine.execute(client,'a','c','admin',{bulkWrite:1,ops:Array.from({length:101},()=>({insert:0,document:{}})),nsInfo:[{ns:'db.items'}],errorsOnly:false},context_id);
    assert.equal(first.outcome,'pending');
    await assert.rejects(engine.action('a','c',context_id,'next'),{code:'UNSURE'});
    assert.equal(engine.status('a','c')[0].transaction_state,'unknown');
    await assert.rejects(engine.execute(client,'a','c','db',{insert:'items',documents:[{}]},context_id),{code:'TRANSACTION_INACTIVE'});
    await engine.action('a','c',context_id,'close');
    assert.equal(dispatched,0);
    assert.deepEqual(events.filter(e=>e.action==='transaction.end'),[{
      action:'transaction.end',outcome:'unknown',reason:'command',transaction_id:id,transaction_status:'unknown',
    }]);
  } finally { await engine.close(); }
});

test('BUG-014 shutdown, grant changes and failed automatic rollback each produce a single final record',async()=>{
  const events:Document[]=[];
  const engine=new Engine({audit(actor,cid,action,db,outcome,fields){events.push({action,outcome,...fields});}});
  let failAbort=false;
  const client={startSession:()=>({
    startTransaction(){},inTransaction:()=>true,
    abortTransaction:async()=>{if(failAbort)throw new Error('unacknowledged');},endSession:async()=>{},
  })} as unknown as MongoClient;
  const create=()=>engine.create(client,'a','c','test','transaction');
  await create();
  await engine.invalidateActor('a','c');
  await create();
  failAbort=true;
  await engine.invalidateActor('a');
  failAbort=false;
  await create();
  await engine.close();
  await engine.close();
  assert.deepEqual(events.filter(e=>e.action==='transaction.end').map(e=>[e.transaction_status,e.reason]),[
    ['rolled_back','grant_changed'],['unknown','member_changed'],['rolled_back','shutdown'],
  ]);
});

test('BUG-014 audit uses confirmed document counts and does not expose other actors or raw values',async t=>{
  const f=await fixture(t),cid=f.connection(),connection={id:cid,name:'Test',updated_at:1};
  const member=await f.app.auth.add('audit-reader','regression-password',false);
  const session=await f.app.auth.login(member.username,'regression-password');
  f.app.store.run('INSERT INTO grants VALUES (?,?,?)',cid,member.id,'editor');
  let result:Document={};
  f.app.connections.get=async()=>({db:()=>({command:async()=>result})}) as unknown as MongoClient;
  const write=async(command:Document,value:Document,status:number,affected:number|null)=>{
    result=value;
    const request={database:'demo',command};
    const review=commandReview(connection,request);
    const response=await f.http.inject({method:'POST',url:'/api/connections/'+cid+'/execute',headers:f.headers(session),
      payload:{...request,confirmation:responseFor(review,review.expected,true)}});
    assert.equal(response.statusCode,status,response.body);
    const record=f.app.store.get('SELECT * FROM audit ORDER BY id DESC LIMIT 1')!;
    assert.equal(record.collection_name,'docs');
    assert.equal(record.transaction_id,null);
    assert.equal(record.affected_count,affected);
  };
  const update={update:'docs',updates:[{q:{_id:1},u:{$set:{value:'synthetic-private-text'}},upsert:true,multi:false}]};
  await write(update,{ok:1,n:1,nModified:0},200,0);
  await write(update,{ok:1,n:1,nModified:0,upserted:[{index:0,_id:1}]},200,1);
  await write({delete:'docs',deletes:[{q:{_id:1},limit:1}]},{ok:1,n:1},200,1);
  const insert={insert:'docs',documents:[{_id:1},{_id:1}]};
  await write(insert,{ok:1,n:1,writeErrors:[{index:1,code:11000}]},422,1);
  // Use an independent write. Retrying the previous partial batch would be blocked before dispatch.
  await write({insert:'docs',documents:[{_id:2}]},{ok:1,n:1,writeConcernError:{code:64}},409,null);
  assert.equal(f.app.store.get("SELECT outcome FROM audit ORDER BY id DESC LIMIT 1")?.outcome,'unknown');
  f.app.store.audit(f.admin.user.id,cid,'other.actor');
  const list=await f.http.inject({method:'GET',url:'/api/audit',headers:f.headers(session)});
  assert.equal(list.statusCode,200);
  const rows=list.json().records;
  assert.equal(rows.length,5);
  assert(rows.every((r:Document)=>r.actor_id===member.id && r.transaction_status===null));
  assert(!JSON.stringify(rows).includes('synthetic-private-text'));
});
