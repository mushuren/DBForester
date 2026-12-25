import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './harness.js';

test('UX-014 stable history, exact filters and a complete, independent transaction timeline', async t => {
  const f = await fixture(t), store = f.app.store, actor = f.admin.user.id;
  const read = async (params = '', session = f.admin) => {
    const res = await f.http.inject({ method:'GET', url:'/api/audit' + params, headers:f.headers(session) });
    assert.equal(res.statusCode, 200, res.body.slice(0, 160));
    return res.json();
  };
  store.transaction(() => {
    store.audit(actor, 'deleted', 'transaction.start', 'db', 'succeeded', {transaction_id:'t1'});
    store.audit(actor, 'deleted', 'delete', 'db', 'succeeded', {transaction_id:'t1', collection_name:'books',affected_count:1});
    for (let i=0; i<1008; i++) store.audit(actor, 'other', 'find', 'db');
    store.run('UPDATE audit SET created_at=10');
  });
  assert.equal((await read()).records.length,100);
  const page = await read('?paged=true');
  assert.equal(page.records.length,20);
  assert.equal(page.has_more,true);
  store.audit(actor, 'deleted','transaction.end','db','succeeded',{transaction_id:'t1',transaction_status:'rolled_back',reason:'explicit_abort'});
  const ids:number[] = page.records.map((r:any)=>r.id);
  let cursor=page.next_cursor;
  while(cursor) {
    const next = await read('?paged=true&limit=100&cursor='+encodeURIComponent(cursor));
    assert.equal(next.as_of_id,page.as_of_id);
    ids.push(...next.records.map((r:any)=>r.id));
    cursor=next.next_cursor;
    if (!cursor) assert.equal(next.records.at(-1).transaction_status,'active');
  }
  assert.deepEqual(ids,Array.from({length:1010},(_,i)=>1010-i));
  const firstAgain=await read('?cursor='+encodeURIComponent(page.first_cursor));
  assert.deepEqual(firstAgain.records,page.records);
  const match = await read('?from=10&to=11&actor_id='+actor+'&connection_id=deleted&database=db&collection=books&action=delete&outcome=succeeded&transaction_status=rolled_back');
  assert.equal(match.records.length,1);
  assert.equal(match.records[0].affected_count,1);
  assert.equal((await read('?to=10')).records.length,0);
  const detail = await read('?transaction_id=t1&timeline=true&limit=2');
  assert.deepEqual(detail.records.map((r:any)=>r.action),['transaction.start','delete']);
  assert(detail.records.every((r:any)=>r.reason==='explicit_abort'&&r.transaction_status==='rolled_back'));
  assert.equal((await read('?transaction_id=t1&timeline=true&limit=2&cursor='+encodeURIComponent(detail.next_cursor))).records[0].action,'transaction.end');
  const user = await f.app.auth.add('reader','regression-password',false);
  const other = await f.app.auth.login(user.username,'regression-password');
  store.audit(user.id,null,'own');
  assert.equal((await read('?transaction_id=t1&actor_id='+actor,other)).records.length,0);
  const mine = await read('?paged=true&facets=true',other);
  assert.equal(mine.records.length,1);
  assert(!JSON.stringify(mine).includes('deleted'));
  for (const query of ['?from=4&to=2','?cursor=invalid','?timeline=true','?limit=501']) {
    const res = await f.http.inject({method:'GET',url:'/api/audit'+query,headers:f.headers(f.admin)});
    assert.equal(res.statusCode,query === '?limit=501' ? 422 : 400,query);
  }
});

test('UX-014 preserve the recorded label across rename and deletion, omit it for personal and legacy rows',async t=>{
  const f=await fixture(t),store=f.app.store,cid=f.connection();
  const user=await f.app.auth.add('author','regression-password',false);
  const other=await f.app.auth.login('author','regression-password');
  const history=async(session=f.admin)=>{
    const res=await f.http.inject({method:'GET',url:'/api/audit?facets=true&connection_id='+cid,headers:f.headers(session)});
    assert.equal(res.statusCode,200);
    return res.json();
  };
  store.run("INSERT INTO audit(actor_id,connection_id,action,outcome,created_at) VALUES(?,?,'legacy','succeeded',1)",user.id,cid);
  store.run("UPDATE connections SET name='Before',environment_name='开发',environment_color='blue' WHERE id=?",cid);
  store.audit(user.id,cid,'transaction.start','db','succeeded',{transaction_id:'old'});
  store.run("UPDATE connections SET name='After',environment_name=NULL,environment_color=NULL WHERE id=?",cid);
  store.audit(user.id,cid,'find','db');
  store.run('DELETE FROM connections WHERE id=?',cid);
  store.recoverTransactions();
  const {records,facets}=await history();
  const original={name:'Before',environment:{name:'开发',color:'blue'}};
  assert.deepEqual(records.map((r:any)=>r.connection_label),[original,{name:'After',environment:null},original,undefined]);
  assert.equal(facets.labels.length,2);
  assert.doesNotMatch(JSON.stringify({records,facets}),/mongodb:|test-secret/);
  const personal=await history(other);
  assert.equal(personal.records.length,4);
  assert.doesNotMatch(JSON.stringify(personal),/Before|After|connection_label|开发/);
});
