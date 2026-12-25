import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../../src/web/shared/api/api';
import { autoListIndexes, IndexListing } from '../../src/web/shared/api/indexListings';
import type { Execution } from '../../src/web/shared/types';

test('only confirmed listIndexes for an ordinary or time series collection can auto-load',()=>{
  for(const state of ['checking','failed','unknown','denied'])assert.equal(autoListIndexes(state,'collection'),false);
  for(const type of ['view','unknown',undefined])assert.equal(autoListIndexes('available',type),false);
  assert(autoListIndexes('available','collection'));
  assert(autoListIndexes('available','timeseries'));
});

test('tree and page share one first batch, one continuation and one owner',async()=>{
  let calls=0;
  const closed:string[]=[];
  const entry=new IndexListing(async id=>{calls++;return {result:[{name:id?'second':'first'}],context_id:'own'};},id=>closed.push(id));
  const leave=entry.subscribe(()=>{}),release=entry.subscribe(()=>{});
  await Promise.all([entry.load(),entry.load()]);
  await entry.load();
  assert.equal(calls,1);
  leave();await Promise.resolve();assert.deepEqual(closed,[]);
  await Promise.all([entry.load('next'),entry.load('next')]);
  assert.equal(calls,2);
  assert.deepEqual(entry.snapshot().data,[{name:'first'},{name:'second'}]);
  release();await Promise.resolve();assert.deepEqual(closed,['own']);
  assert.equal(entry.snapshot().incomplete,true);
});

test('abandoned late responses release the returned context and never replace a new list',async()=>{
  const closed:string[]=[];
  let resolve!:(value:Execution)=>void;
  const entry=new IndexListing(()=>new Promise(accept=>resolve=accept),id=>closed.push(id));
  const leave=entry.subscribe(()=>{});
  const old=entry.load();await Promise.resolve();
  entry.invalidate();const answer=resolve;const fresh=entry.load();await Promise.resolve();
  resolve({result:[{name:'new'}]});await fresh;
  answer({context_id:'stale',result:[{name:'old'}]});await old;
  assert.deepEqual(entry.snapshot().data,[{name:'new'}]);
  assert.deepEqual(closed,['stale']);leave();
});

test('failed manual refresh marks prior rows stale and a denial removes them',async()=>{
  let status=200;
  const entry=new IndexListing(async()=>{if(status!==200)throw new ApiError('失败',status,{});return {result:[{name:'a'}]};},()=>{});
  const release=entry.subscribe(()=>{});
  await entry.load();status=503;await entry.load('refresh');
  assert.equal(entry.snapshot().data?.length,1);assert(entry.snapshot().incomplete);
  status=403;await entry.load('refresh');assert.equal(entry.snapshot().data,undefined);release();
});
