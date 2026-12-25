import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/core/store.js';
import { fixture } from './harness.js';

const url = '/api/auth/me/workbench-preferences';
const layout = {mode:'query', screen:'wide', height:216, collapsed:true};

test('workbench preferences are strictly scoped to member and verified connection source', async t => {
  const f = await fixture(t), {store, auth, vault, connections} = f.app;
  const cid = f.connection();
  const configure = (host:string, password:string) => {
    const secret = vault.encrypt({uri:'mongodb://user:'+password+'@'+host+'/admin', options:{}});
    store.run('UPDATE connections SET secret=?, updated_at=updated_at+1 WHERE id=?', secret, cid);
    return connections.querySource(connections.resolve(cid))!.id;
  };
  const first = configure('localhost','private-value');
  const member = await auth.add('reader','regression-password',false);
  const reader = await auth.login('reader','regression-password');
  const get = (session=reader) => f.http.inject({url:url+'?connection_id='+cid,headers:f.headers(session)});
  const put = (payload:object) => f.http.inject({method:'PUT',url,headers:f.headers(reader),payload});
  const enable = {connection_id:cid,source:first,autoPreview:true};
  assert.equal((await get()).statusCode,404);
  assert.equal((await put(enable)).statusCode,404);
  store.run('INSERT INTO grants VALUES (?,?,?)',cid,member.id,'reader');
  const defaults = {editor:'visual',layouts:[],source:first,autoPreview:false};
  assert.deepEqual((await get()).json(),defaults);
  for (const invalid of [{editor:'x'}, {layout:{...layout,height:-1}}, {layout:{...layout,screen:'unknown'}},
    {...enable,filter:{secret:'private-value'}}, {...enable,user_id:member.id}, {editor:'json',layout}])
    assert.equal((await put(invalid)).statusCode,422);
  for (const change of [{editor:'json'}, {layout}, enable]) assert.equal((await put(change)).statusCode,204);
  assert.deepEqual((await get(f.admin)).json(),defaults);
  assert.deepEqual((await get()).json(),{editor:'json',layouts:[layout],source:first,autoPreview:true});
  configure('localhost','new-password');
  assert.equal((await get()).json().autoPreview,true);
  configure('example.invalid','new-password');
  assert.equal((await get()).json().autoPreview,false);
  assert.equal((await put(enable)).statusCode,409);
  configure('localhost','private-value');
  assert.equal((await get()).json().autoPreview,true);
  assert.equal((await put({...enable,autoPreview:false})).statusCode,204);
  assert.equal((await get()).json().autoPreview,false);
  await put(enable);
  store.run('DELETE FROM connections WHERE id=?',cid);
  assert.equal(store.all('SELECT * FROM workbench_previews').length,0);
  store.run('DELETE FROM members WHERE id=?',member.id);
  for (const table of ['workbench_editors','workbench_layouts']) assert.equal(store.all('SELECT * FROM '+table).length,0);
});

test('existing SQLite instance gains preference tables idempotently and retains layout and login', async t => {
  const f = await fixture(t);
  for (const table of ['workbench_editors','workbench_layouts','workbench_previews']) f.app.store.run('DROP TABLE '+table);
  for (let i=0;i<2;i++) {
    const migrated = new Store(f.dataDir, f.app.instance.id);
    migrated.close();
    if (!i) {
      const response=await f.http.inject({method:'PUT',url,headers:f.headers(f.admin),payload:{layout}});
      assert.equal(response.statusCode,204);
    }
    assert.deepEqual((await f.http.inject({url,headers:f.headers(f.admin)})).json().layouts,[layout]);
  }
});
