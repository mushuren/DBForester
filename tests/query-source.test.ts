import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './harness.js';
import { Store, now } from '../src/core/store.js';
import { querySourceKeys } from '../src/core/query-source.js';
import { connectionReview } from '../src/shared/admin-confirmation.js';
import { responseFor } from '../src/shared/confirmation.js';

const query={database:'db',collection:'books',mode:'native',command:{find:'books',filter:{topic:'private-title'}}};
const history={query,duration:2,count:3}, favorite={name:'saved',query};
const uri='mongodb://demo:one@a,b/db?replicaSet=rs';

test('UX-011 driver defaults, seed order and password changes retain source, endpoint and identity changes do not',async t=>{
  const f=await fixture(t);
  const get=(uri:string,options={})=>querySourceKeys(f.app.vault,'connection',{uri,options})!.id;
  const a=get(uri);
  assert.equal(get('mongodb://demo:two@B:27017,a/db?authSource=db&replicaSet=rs',{connectTimeoutMS:4200}),a);
  assert.equal(get('mongodb://a,b/db?replicaSet=rs',{auth:{username:'demo',password:'other'}}),a);
  for(const replacement of ['demo:one@c,b','demo:one@a:27018,b','other:one@a,b'])
    assert.notEqual(get('mongodb://'+replacement+'/db?replicaSet=rs'),a);
  for(const suffix of ['&authSource=admin','&authMechanism=SCRAM-SHA-256'])assert.notEqual(get(uri+suffix),a);
  assert.notEqual(get(uri.replace('=rs','=rs2')),a);
  assert.notEqual(get('mongodb://a'),get('mongodb://a/?directConnection=true'));
  assert.notEqual(get('mongodb+srv://test.a.local'),get('mongodb+srv://test.b.local'));
});

test('UX-011 previous source stays encrypted, cannot be overwritten or cleared from the current source',async t=>{
  const f=await fixture(t),headers=f.headers(f.admin),url='/api/connections';
  let c=(await f.http.inject({method:'POST',url,headers,payload:{name:'office',uri,environment:{name:'测试',color:'green'}}})).json().connection;
  const root=url+'/'+c.id;
  const call=(method:'GET'|'POST'|'PATCH'|'DELETE',suffix:string,payload?:object,source=c.source_id,params='')=>
    f.http.inject({method,url:root+'/query-'+suffix+'?source='+source+params,headers,payload});
  const edit=async(changes:object)=>{
    const body={revision:c.updated_at,name:c.name,...changes};
    const res=await f.http.inject({method:'PUT',url:root,headers,payload:{...body,confirmation:responseFor(connectionReview(c,body))}});
    assert.equal(res.statusCode,200,res.body);
    c=res.json().connection;
  };
  const a=c.source_id;
  const first=(await call('POST','history',history)).json().id;
  const key='favorites/'+(await call('POST','favorites',favorite)).json().id;
  await edit({name:'office2',environment:null,timeouts:{query:15},read_only:true,uri:uri.replace('one','two')});
  assert.equal(c.source_id,a);
  assert.equal((await call('GET','history')).json().items.length,1);
  const previous=c.runtime_revision;
  await edit({uri:uri.replace('demo','second')});
  assert.notEqual(c.source_id,a);
  const stale=await f.http.inject({method:'POST',url:root+'/execute',headers,payload:{
    database:'db',command:{find:'books'},connection_revision:previous}});
  assert.equal(stale.statusCode,409);
  assert.equal((await call('GET','history')).json().items.length,0);
  assert.equal((await call('POST','history',history,a)).statusCode,409);
  assert.equal((await call('POST','favorites',favorite,a)).statusCode,409);
  assert.equal((await call('DELETE','history',undefined,a)).statusCode,409);
  assert.equal((await call('DELETE',key)).statusCode,404);
  const other=await call('GET','favorites',undefined,c.source_id,'&scope=other');
  assert.doesNotMatch(other.body,/demo|second|authSource|replicaSet|mongodb:|"identity"/);
  const original=other.json().items[0].source;
  assert.equal(original.identity_changed,true);
  assert.equal(original.environment.name,'测试');
  assert.equal(original.name,'office');
  assert.equal(original.target_address,'a,b');
  assert.equal((await call('PATCH',key,{query},c.source_id,'&origin='+a)).statusCode,409);
  assert.equal((await call('PATCH',key,{name:'renamed'},c.source_id,'&origin='+a)).statusCode,200);
  const second=(await call('POST','history',history)).json().id;
  assert.notEqual(first,second);
  assert.equal((await call('POST','history',history)).json().id,second);
  assert.equal((await call('DELETE','history')).statusCode,200);
  await edit({uri});
  assert.equal((await call('GET','history')).json().items[0].id,first);
  const row=(await call('GET','favorites')).json().items[0];
  assert.equal(row.name,'renamed');
  assert.equal(row.source.saved_at,original.saved_at);
  assert.doesNotMatch(JSON.stringify(f.app.store.all('SELECT * FROM query_history')),/private-title|office|demo|a,b/);
});

test('UX-011 legacy SQLite history and favorites stay unassigned after repeated migration',async t=>{
  const f=await fixture(t),store=f.app.store,user=f.admin.user.id,headers=f.headers(f.admin);
  const c=(await f.http.inject({method:'POST',url:'/api/connections',headers,payload:{name:'office',uri}})).json().connection;
  for(const table of ['query_history','query_favorites'])
    store.db.exec('DROP INDEX '+table+'_source; ALTER TABLE '+table+' DROP COLUMN source_key');
  store.run('INSERT INTO query_history VALUES(?,?,?,?,?,?)','h',user,c.id,'digest',f.app.vault.encrypt(history),now());
  store.run('INSERT INTO query_favorites VALUES(?,?,?,?,?)','f',user,c.id,f.app.vault.encrypt(favorite),now());
  for(let i=0;i<2;i++)new Store(f.dataDir,f.app.instance.id).close();
  for(const kind of ['history','favorites']){
    const url='/api/connections/'+c.id+'/query-'+kind;
    assert.deepEqual((await f.http.inject({method:'GET',url,headers})).json().items,[]);
    const old=(await f.http.inject({method:'GET',url:url+'?scope=other',headers})).json().items;
    assert.equal(old.length,1);assert.equal(old[0].source,null);assert.deepEqual(old[0].query,query);
    assert.equal((await f.http.inject({method:'DELETE',url:url+'/'+old[0].id+'?source='+c.source_id+'&origin=legacy',headers})).statusCode,200);
  }
});
