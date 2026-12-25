import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadCache, mutationAffects } from '../../src/web/shared/api/readCache';
import { metadataScope, collectionPath } from '../../src/web/shared/api/resourceMetadata';
import { clearReadSession, post } from '../../src/web/shared/api/api';
import { IndexListing, listings } from '../../src/web/shared/api/indexListings';
import '../../src/web/shared/api/queries';
import type { Connection } from '../../src/web/shared/types';

test('metadata scope isolates sessions, revisions and grants, sharing one request within the same database',async()=>{
  const c={id:'c',role:'admin',runtime_revision:1} as Connection;
  const scope=metadataScope(c);
  assert.notEqual(scope,metadataScope({...c,runtime_revision:2}));
  assert.notEqual(scope,metadataScope({...c,role:'editor'}));
  clearReadSession();assert.notEqual(scope,metadataScope(c));
  const path=collectionPath('c','library');
  const url=collectionPath('c','a #','a+b?');
  assert.equal(url,'/connections/c/databases/a%20%23/collections?names_only=true&search=a%2Bb%3F');
  const paths:string[]=[];
  let clock=0;
  const cache=new ReadCache(async p=>{paths.push(p);return {collections:[{name:'x'}]};},()=>clock);
  assert.equal(cache.peek(scope,path),undefined);assert.equal(cache.size,0);
  await Promise.all([cache.ensure(scope,path),cache.ensure(scope,path)]);
  assert.deepEqual(cache.peek(scope,path),{collections:[{name:'x'}]});
  await cache.ensure(scope,path.split('?')[0]);
  clock=29999;await cache.ensure(scope,path);assert.equal(paths.length,2);
  clock=30000;assert.equal(cache.peek(scope,path),undefined);await cache.ensure(scope,path);assert.equal(paths.length,3);
  cache.invalidate(p=>mutationAffects('/connections/other/permissions',p),false,true);
  assert(cache.fresh(scope,path));
  cache.invalidate(p=>mutationAffects('/connections/c/permissions',p),false,true);
  assert.equal(cache.snapshot(scope,path).data,undefined);
  await cache.ensure(scope,path);
  for(let i=0;i<100;i++)await cache.ensure(scope,collectionPath('c','library',String(i)));
  assert(cache.size<=64);
});

test('index changes invalidate the affected collection only and privileges invalidate all linked metadata',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({result:{ok:1}}));
  t.after(()=>clearReadSession());
  const add=async(name:string)=>{
    const entry=new IndexListing(async()=>({result:[]}),()=>{});
    listings.set(JSON.stringify(['c','db',name]),entry);
    t.after(entry.subscribe(()=>{}));
    await entry.load();
    return entry;
  };
  const one=await add('a'),two=await add('b');
  const send=(command:object)=>post('/connections/c/execute',{database:'db',command});
  await send({find:'a'});await send({insert:'a',documents:[{}]});
  assert(one.snapshot().data);
  await send({createIndexes:'a',indexes:[]});assert.equal(one.snapshot().data,undefined);assert(two.snapshot().data);
  await send({grantRolesToUser:'test'});assert.equal(two.snapshot().data,undefined);
});
