import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './harness.js';
import { Store, now } from '../src/core/store.js';

const query = { database:'library', collection:'books', mode:'native', command:{find:'books',filter:{title:'confidential-title'}} };
function sourceFor(f:Awaited<ReturnType<typeof fixture>>,cid:string) {
  const secret=f.app.vault.encrypt({uri:'mongodb://localhost:27017',options:{}});
  f.app.store.run('UPDATE connections SET secret=? WHERE id=?',secret,cid);
  return f.app.connections.querySource(f.app.connections.resolve(cid))!.id;
}
const history = { query, duration:28, count:10 };
const favorite = { query, name:'private-favorite' };

test('private query storage encrypts content, restricts members and validates read-only commands', async t => {
  const f = await fixture(t), {store, auth} = f.app;
  const cid = f.connection(), other = f.connection('other');
  const sources:Record<string,string>={[cid]:sourceFor(f,cid),[other]:sourceFor(f,other)};
  const member = await auth.add('reader','regression-password',false);
  store.run('INSERT INTO grants VALUES (?,?,?)',cid,member.id,'reader');
  const reader = await auth.login('reader','regression-password');
  const call = (method:'POST'|'GET'|'DELETE'|'PATCH', suffix:string, payload?:object, session=f.admin, connection=cid) =>
    f.http.inject({method, url:'/api/connections/'+connection+'/query-'+suffix+'?source='+sources[connection], headers:f.headers(session), payload});
  const h = await call('POST','history',history), fav = await call('POST','favorites',favorite);
  assert.equal(h.statusCode,200,h.body);
  assert.equal(fav.statusCode,200,fav.body);
  for (const table of ['query_history','query_favorites']) {
    const raw = store.get('SELECT * FROM ' + table)!;
    assert.doesNotMatch(JSON.stringify(raw),/confidential-title|library|books|private-favorite/);
    assert.deepEqual(f.app.vault.decrypt<{query:typeof query}>(raw.payload).query,query);
  }
  for (const kind of ['favorites','history']) {
    assert.deepEqual((await call('GET',kind,undefined,reader)).json().items,[]);
    assert.deepEqual((await call('GET',kind,undefined,f.admin,other)).json().items,[]);
    const key = kind + '/' + (kind === 'history' ? h : fav).json().id;
    assert.equal((await call('DELETE',key,undefined,reader)).statusCode,404);
    assert.equal((await call('DELETE',key,undefined,f.admin,other)).statusCode,404);
    assert.equal((await call('GET',kind)).json().items.length,1);
  }
  const key = 'favorites/' + fav.json().id;
  assert.equal((await call('PATCH',key,{name:'rename'},reader)).statusCode,404);
  assert.equal((await call('PATCH',key,{name:'rename'})).statusCode,200);
  assert.equal((await call('PATCH',key,{query:{...query,command:{find:'books',sort:{z:1,a:-1}}}})).statusCode,200);
  const row = (await call('GET','favorites')).json().items[0];
  assert.equal(row.name,'rename'); assert.deepEqual(Object.keys(row.query.command.sort),['z','a']);
  assert.equal((await call('POST','history',{...history,user_id:member.id})).statusCode,422);
  for (const command of [
    {update:'books'}, {aggregate:'books',pipeline:[{$out:'other'}]},
    {aggregate:'books',pipeline:[{$merge:{into:'target'}}]}, {find:'books', filter:{'account.password':'abc'}},
    {find:'books',filter:{uri:'mongodb://host'}}, {find:'books',filter:{$where:'x'}}, {find:'different'},
  ]) {
    assert.equal((await call('POST','history',{...history,query:{...query,command}})).statusCode,400);
    assert.equal((await call('POST','favorites',{...favorite,query:{...query,command}})).statusCode,400);
  }
  assert.equal((await call('DELETE',key)).statusCode,200);
  assert.equal((await call('POST','favorites',favorite,reader)).statusCode,200);
  store.run('DELETE FROM grants WHERE user_id=?',member.id);
  assert.equal((await call('GET','favorites',undefined,reader)).statusCode,404);
  store.run('DELETE FROM members WHERE id=?',member.id);
  assert.equal(store.all('SELECT * FROM query_favorites').length,0);
  store.run('DELETE FROM connections WHERE id=?',cid);
  assert.equal(store.all('SELECT * FROM query_history').length,0);
});

test('history recency, encrypted persistence, count and time bounds, clear and reset',async t=>{
  const f=await fixture(t), {store}=f.app;
  const cid=f.connection(),source=sourceFor(f,cid);
  const root='/api/connections/'+cid+'/query-';
  const call=(method:'POST'|'GET'|'DELETE',suffix:string,payload?:object)=>
    f.http.inject({method,url:root+suffix+'?source='+source,headers:f.headers(f.admin),payload});
  const record=(i:number,count=0)=>call('POST','history',{...history,count,query:{...query,command:{find:'books',filter:{i}}}});
  for(let i=0;i<=100;i++)assert.equal((await record(i)).statusCode,200);
  const before=(await call('GET','history')).json().items;
  assert.equal(before.length,100);
  assert.equal(before.some((r:typeof history & {query:{command:{filter:{i:number}}}})=>r.query.command.filter.i===0),false);
  const refreshed=(await record(1,42)).json().id;
  const after=(await call('GET','history')).json().items;
  assert.equal(after.length,100);assert.equal(after[0].count,42);assert.equal(after[0].id,refreshed);
  assert.equal((await call('DELETE','history/'+refreshed)).statusCode,200);
  await call('POST','favorites',favorite);
  const second = new Store(f.dataDir,f.app.instance.id);
  try {
    assert.equal(second.all('SELECT id FROM query_history').length,99);
    const row=second.get('SELECT payload FROM query_favorites')!;
    const saved=f.app.vault.decrypt<typeof favorite>(row.payload);
    assert.deepEqual({name:saved.name,query:saved.query},favorite);
  } finally { second.close(); }
  store.run('UPDATE query_history SET updated_at=?',now()-31*86400);
  assert.equal((await call('GET','history')).json().items.length,0);
  await record(101);await call('DELETE','history');
  assert.equal((await call('GET','history')).json().items.length,0);
  assert.equal((await call('GET','favorites')).json().items.length,1);
  await record(102);await f.app.reset();
  for(const table of ['query_history','query_favorites'])assert.equal(store.all('SELECT * FROM '+table).length,0);
});
