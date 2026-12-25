import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mutationAffects, ReadCache, readFreshness } from '../../src/web/shared/api/readCache.ts';

const deferred=()=>{let resolve!:(value:unknown)=>void,reject!:(error:Error)=>void;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

test('GET readers share in-flight work and the 30s freshness window',async()=>{
  let now=1000,calls=0;const pending=deferred();
  const cache=new ReadCache(()=>{calls++;return pending.promise;},()=>now);
  const a=cache.subscribe('scope','/connections/c/databases',()=>{});
  const b=cache.subscribe('scope','/connections/c/databases',()=>{});
  const first=cache.ensure('scope','/connections/c/databases');
  assert.equal(cache.ensure('scope','/connections/c/databases'),first);
  await tick();assert.equal(calls,1);pending.resolve({databases:['one']});await first;
  now+=29_999;await cache.ensure('scope','/connections/c/databases');assert.equal(calls,1);
  now++;await cache.ensure('scope','/connections/c/databases');assert.equal(calls,2);
  a();b();
});

test('refresh keeps previous content through loading and failure; manual invalidation bypasses freshness',async()=>{
  let request=deferred();const cache=new ReadCache(()=>request.promise);
  cache.subscribe('scope','/catalog',()=>{});
  let run=cache.ensure('scope','/catalog');request.resolve(['initial']);await run;
  request=deferred();cache.invalidate(()=>true);run=cache.ensure('scope','/catalog');
  assert.deepEqual(cache.snapshot('scope','/catalog').data,['initial']);assert.equal(cache.snapshot('scope','/catalog').pending,true);
  request.reject(new Error('offline'));await run;
  assert.deepEqual(cache.snapshot('scope','/catalog').data,['initial']);assert.equal(cache.snapshot('scope','/catalog').error,'offline');
  request=deferred();cache.invalidate(()=>true);run=cache.ensure('scope','/catalog');request.resolve(['new']);await run;
  assert.deepEqual(cache.snapshot('scope','/catalog').data,['new']);assert.equal(cache.snapshot('scope','/catalog').error,'');
});

test('hidden last reader aborts GET; delayed response cannot overwrite the reactivated request',async()=>{
  const old=deferred(),fresh=deferred();let calls=0;const signals:AbortSignal[]=[];
  const cache=new ReadCache((_path,signal)=>{signals.push(signal);return ++calls===1?old.promise:fresh.promise;});
  const unsubscribe=cache.subscribe('scope','/jobs',()=>{});const first=cache.ensure('scope','/jobs');await tick();unsubscribe();
  assert.equal(signals[0].aborted,true);
  cache.subscribe('scope','/jobs',()=>{});const next=cache.ensure('scope','/jobs');fresh.resolve('current');await next;old.resolve('obsolete');await first;
  assert.equal(cache.snapshot('scope','/jobs').data,'current');
});

test('workspace and session disposal reject delayed data and leave other scopes isolated',async()=>{
  const pending=deferred();const cache=new ReadCache(()=>pending.promise);
  const off=cache.subscribe('old','/list',()=>{});const work=cache.ensure('old','/list');await tick();
  cache.snapshot('other','/list');cache.clear('old');pending.resolve('old secret');await work;
  assert.equal(cache.snapshot('old','/list').data,undefined);off();assert.equal(cache.size,1);
  cache.clear();assert.equal(cache.size,0);
});

test('invalidation only refreshes subscribed readers and coalesces with manual reload',async()=>{
  let calls=0;const cache=new ReadCache(async()=>++calls);
  cache.subscribe('active','/list',()=>{});await cache.ensure('active','/list');
  await cache.ensure('hidden','/list');
  cache.invalidate(()=>true,true);await cache.ensure('active','/list');await tick();
  assert.equal(calls,3);assert.equal(cache.snapshot('hidden','/list').invalidated,true);
});

test('login-lifetime catalog cache, metadata defaults, and auth exclusion',async()=>{
  assert.equal(readFreshness('/catalog'),Infinity);
  for(const suffix of ['databases','databases/admin/collections','databases/admin/stats','capabilities'])assert.equal(readFreshness('/connections/c/'+suffix),30_000);
  for(const suffix of ['overview','jobs','files'])assert.equal(readFreshness('/connections/c/'+suffix),0);
  let calls=0;const cache=new ReadCache(async()=>++calls);await cache.ensure('session','/catalog');await cache.ensure('session','/catalog');assert.equal(calls,1);
  assert.throws(()=>cache.ensure('session','/auth/me'),/Authentication/);
  cache.clear();await cache.ensure('session','/catalog');assert.equal(calls,2);
});

test('mutations invalidate connection metadata and grants without crossing another connection',()=>{
  assert.equal(mutationAffects('/connections/a/execute','/connections/a/databases/db/collections'),true);
  assert.equal(mutationAffects('/connections/a/execute','/connections/a/databases/db/stats'),true);
  assert.equal(mutationAffects('/connections/a/execute','/connections/b/databases/db/stats'),false);
  assert.equal(mutationAffects('/connections/a/execute','/connections/a/capabilities'),true);
  assert.equal(mutationAffects('/connections/a/execute','/connections/b/databases'),false);
  assert.equal(mutationAffects('/connections/a/execute','/catalog'),false);
  assert.equal(mutationAffects('/connections/a/files','/connections/a/files'),true);
  assert.equal(mutationAffects('/connections/a/files','/connections/b/files'),false);
  assert.equal(mutationAffects('/connections/a','/connections'),true);
  assert.equal(mutationAffects('/connections/a','/connections/a/overview'),true);
  assert.equal(mutationAffects('/connections/a/grants','/connections'),true);
  // Demoting/disabling a member can change the effective role on every connection.
  assert.equal(mutationAffects('/members/user','/connections'),true);
  assert.equal(mutationAffects('/members/user','/connections/a/grants'),true);
});

test('sorting invalidates only the shared connection list, preserving workspace reads',()=>{
  assert.equal(mutationAffects('/connections/order','/connections'),true);
  for(const path of ['/connections/a/databases','/connections/a/overview','/connections/a/capabilities','/connections/a/jobs','/connections/order/databases','/catalog']){
    assert.equal(mutationAffects('/connections/order',path),false,path);
  }
});
