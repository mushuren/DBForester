import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectionTests, DraftConnectionTest } from '../../src/web/features/connections/connectionTests.ts';

test('BUG-008 failure replaces success, responses are scoped by id and runtime revision',()=>{
  const tests=new ConnectionTests();
  const a={id:'a',name:'同名',updated_at:1}, b={...a,id:'b'};
  const first=tests.begin(a);
  tests.finish(first,{data:{ok:1}});
  assert.deepEqual(tests.current([a,b])?.data,{ok:1});
  const second=tests.begin(b);
  assert.equal(tests.current([a,b])?.data,undefined);
  tests.finish(second,{error:'不可达'});
  const result=tests.current([a,b]);
  assert.equal(result?.id,'b');
  assert.equal(result?.error,'不可达');
  assert.equal(result?.data,undefined);
  assert.ok(result?.finishedAt);
  assert.equal(tests.current([a]),undefined);
  assert.equal(tests.current([a,{...b,updated_at:2}]),undefined);
  assert.equal(tests.current([{...b,updated_at:2,runtime_revision:1}])?.id,'b');
});

test('BUG-008 delays and same-target retries do not replace the most recent result',()=>{
  const tests=new ConnectionTests(), a={id:'a',updated_at:3}, b={id:'b',updated_at:3};
  const slow=tests.begin(a), other=tests.begin(b), retry=tests.begin(a);
  tests.finish(retry,{data:'new'});
  tests.finish(other,{error:'old'});
  tests.finish(slow,{data:'stale'});
  assert.equal(tests.current([a,b])?.data,'new');
  const last=tests.begin(a);
  assert.equal(tests.current([a])?.data,undefined);
  tests.finish(last,{error:'failed'});
  assert.equal(tests.current([a])?.error,'failed');
});

test('UX-001 only reuse successful tests for the lifetime of this configuration within 60 seconds',async()=>{
  let now=0, calls=0;
  const probe=new DraftConnectionTest(()=>now);
  const request=async()=>{calls++;return {ok:true as const,topology:'sharded',uri:'sensitive'};};
  await probe.test(request,false);
  now=59999;
  assert.equal((await probe.test(request,true)).topology,'sharded');
  assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(probe),/sensitive/);
  now=60000;
  await probe.test(request,true);
  assert.equal(calls,2);
  probe.invalidate();
  await probe.test(request,true);
  await assert.rejects(probe.test(async()=>{throw new Error('offline');},false));
  await probe.test(request,true);
  assert.equal(calls,4);
});

test('UX-001 closing the draft discards a late success even if the request ignores cancellation',async()=>{
  const probe=new DraftConnectionTest();
  const late=probe.test(async()=>({ok:true,topology:'standalone'}),false);
  probe.invalidate();
  await assert.rejects(late,{name:'AbortError'});
  const current=await probe.test(async()=>({ok:true,topology:'replica_set'}),true);
  assert.equal(current.topology,'replica_set');
});
