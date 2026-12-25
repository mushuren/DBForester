import assert from 'node:assert/strict';
import test from 'node:test';
import { MongoClient } from 'mongodb';
import type { UriProfile } from '../../src/shared/uri-profile';
import { businessDatabases, userUri } from '../../src/web/features/principals/userUri.ts';

const profile: UriProfile = {scheme:'mongodb', hosts:['db.example.test:27017'], runtime_revision:1, options:{}, warnings:[]};
const target = {kind:'users' as const, name:'paper_reader', database:'admin', connectionId:'test'};

test('UX-017 templates never include a password and always bind the selected authentication database', () => {
  const info = userUri(profile, target, 'paper_data');
  assert.equal(info.template, 'mongodb://paper_reader:<password>@db.example.test:27017/paper_data?authSource=admin');
  assert.equal(info.complete('Demo@123456'), info.template.replace('<password>', 'Demo%40123456'));
  assert.equal(info.masked, info.template.replace('<password>', '••••••••'));
  assert.throws(() => info.complete(''));
  assert.throws(() => info.complete('\ud800'));
  assert.equal(userUri(profile, {...target,database:'accounts'}, '').template,
    'mongodb://paper_reader:<password>@db.example.test:27017/?authSource=accounts');
  assert.throws(() => userUri(profile, {...target,database:'$external'}, ''));
  assert.throws(() => userUri(profile, {...target,kind:'roles'}, ''));
  assert.throws(() => userUri(profile, target, 'a/../admin'));
  assert.throws(() => userUri(profile, target, '中'.repeat(22)));
});

test('UX-017 driver round trip preserves special characters, numeric escapes, Unicode and whitespace exactly once', async () => {
  const user = {...target, name:"测试@:/?#%[]+$,&'()*", database:'accounts+%2F&'};
  const db = '书籍%40+#&';
  const info = userUri({...profile, hosts:['[::1]:27017','db.example.test:27118'],
    options:{replicaSet:'rs+name',tls:true, ...{authSource:'secret',tlsInsecure:true}}},user,db);
  assert.equal(info.local, true);
  assert.doesNotMatch(info.masked, /secret|Insecure/);
  for (const password of ["  @#/?:[]%$!'()*中文 +  ","%40%2540",'<password>', '  ']) {
    const text = info.complete(password);
    assert.ok(!text.includes(password));
    const client = new MongoClient(text);
    const {hosts,credentials,dbName,replicaSet,tls} = client.options;
    assert.equal(credentials?.username,user.name);
    assert.equal(credentials?.password,password);
    assert.equal(credentials?.source,user.database);
    assert.equal(dbName,db);
    assert.equal(replicaSet,'rs+name');
    assert.equal(tls,true);
    assert.deepEqual(hosts.map(h=>h.toString()), ['[::1]:27017','db.example.test:27118']);
    await client.close();
  }
});

test('UX-017 temporary host edits preserve routing and never become credentials or extra URI arguments', async () => {
  for (const host of ['127.0.1.2:27017','localhost','LOCALHOST.:27017','[0:0:0:0:0:0:0:1]', '[::ffff:127.0.0.1]']) {
    assert.equal(userUri(profile,target,'',host).local, true);
  }
  for (const host of ['',' ', 'user@host','mongodb://db','db#x','db/path','db?tls=false','user%40db','db:0','db:65536',
    'db:1.5','127.1','::1','[::z]:21','[::1]:','1.2.3.456','0x7f000001','db,',',db','db,,host','db\\a','ho st','host\nname']) {
    assert.throws(()=>userUri(profile,target,'',host),host);
  }
  const custom = userUri(profile,target,'','db-1:27018, db-2, [::2]:27019');
  assert.equal(custom.local,false);
  assert.match(custom.template, /@db-1:27018,db-2,\[::2\]:27019\//);
  assert.deepEqual(profile.hosts,['db.example.test:27017']);
  for (const options of [{directConnection:true},{loadBalanced:true}]) {
    assert.throws(()=>userUri({...profile,options},target,'','a,b'));
    const c = new MongoClient(userUri({...profile,options},target,'').complete('test'));
    assert.ok(c.options.directConnection || c.options.loadBalanced);
    await c.close();
  }
});

test('UX-017 SRV stays a DNS service and accepts a single domain only', async () => {
  const srv:UriProfile = {...profile, scheme:'mongodb+srv', hosts:['srv.example.test'],options:{tls:true,srvMaxHosts:2,srvServiceName:'custom'}};
  for (const host of ['127.0.0.1','[::1]','localhost','local.host:80','a.b,c.d','a..b','-db.test','db.test?x','a_b.test']) {
    assert.throws(()=>userUri(srv,target,'',host),host);
  }
  const c=new MongoClient(userUri(srv,target,'','remote.example.test').complete('test'));
  assert.equal(c.options.srvHost,'remote.example.test');
  assert.equal(c.options.srvMaxHosts,2);
  assert.equal(c.options.srvServiceName,'custom');
  assert.equal(c.options.tls,true);
  await c.close();
});

test('UX-017 default database is derived only from unambiguous effective business privileges', () => {
  const grant = (db:string,collection='')=>({resource:{db,collection},actions:['find']});
  const books = grant('books','novels');
  assert.deepEqual(businessDatabases([books,grant('books'),grant('admin'),{resource:{cluster:true},actions:['serverStatus']}]),
    {initial:'books', choices:['books']});
  assert.deepEqual(businessDatabases([books,grant('news')]),{initial:'',choices:['books','news']});
  for (const extra of [grant(''),grant('','x'),{resource:{anyResource:true},actions:['anyAction']},{resource:{}},null]) {
    assert.equal(businessDatabases([books,extra]).initial,'');
  }
  for (const value of [undefined,{},[],[{role:'read',db:'books'}],[grant('local'),grant('config')]]) {
    assert.deepEqual(businessDatabases(value),{initial:'',choices:[]});
  }
});
