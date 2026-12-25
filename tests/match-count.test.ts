import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { type MongoClient, Long, type Document } from 'mongodb';
import { commandReview, responseFor } from '../src/shared/confirmation.js';
import { fixture } from './harness.js';

async function setup(t:TestContext) {
  const f=await fixture(t), cid=f.connection(), base='/api/connections/'+cid, headers=f.headers(f.admin);
  const target=await f.http.inject({method:'GET',url:base+'/document-target?database=db&collection=books',headers});
  const target_revision=target.json().revision;
  const command={aggregate:'books',pipeline:[{$match:{title:'book'}},{$count:'matched'}],cursor:{}};
  const post=(overrides:Document={})=>f.http.inject({method:'POST',url:base+'/execute',headers,
    payload:{database:'db',command,match_count:true,target_revision,connection_revision:1,...overrides}});
  const calls:Document[]=[];
  let reply:()=>Promise<Document>=async()=>({cursor:{id:Long.ZERO,firstBatch:[{matched:Long.fromInt(237)}]}});
  f.app.connections.get=async()=>({db:()=>({command:(body:Document,options:Document)=>{
    assert.ok(options.signal instanceof AbortSignal);
    calls.push(body); return reply();
  }})} as unknown as MongoClient);
  async function drop() {
    f.app.engine.execute=async()=>({result:{ok:1}});
    const input={database:'db',command:{drop:'books'}};
    const rule=commandReview({id:cid,name:'Test',updated_at:1},input);
    return f.http.inject({method:'POST',url:base+'/execute',headers,
      payload:{...input,confirmation:responseFor(rule,rule.expected,true)}});
  }
  return {calls,command,post,drop,setReply:(next:typeof reply)=>{reply=next;}};
}

test('UX-009 only accepts a guarded two-stage count and does not keep an open cursor',async t=>{
  const {calls,command,post,setReply}=await setup(t);
  for(const input of [{command:{...command,pipeline:[{$match:{}},{$out:'other'}]}},
    {command:{find:'books'}},{context_id:'other'},{target_revision:undefined},{connection_revision:undefined},
    {command:{...command,pipeline:[{$match:{},$skip:1},{$count:'matched'}]}}])
    assert.equal((await post(input)).statusCode,422);
  assert.equal((await post({connection_revision:2})).statusCode,409);
  assert.equal(calls.length,0);
  const res=await post();
  assert.equal(res.statusCode,200,res.body);
  assert.deepEqual(res.json().result,{documents:[{matched:{$numberLong:'237'}}],has_more:false});
  assert.equal(calls[0].maxTimeMS,30000);
  assert.deepEqual(calls[0].pipeline,command.pipeline);
  setReply(async()=>({cursor:{id:1,firstBatch:[]}}));
  assert.equal((await post()).statusCode,502);
});

test('UX-009 pending count does not block a confirmed operation and discards late results', {timeout:5000},async t=>{
  const {post,drop,setReply}=await setup(t);
  let release!:()=>void,started!:()=>void;
  const wait=new Promise<void>(done=>{release=done;});
  const ready=new Promise<void>(done=>{started=done;});
  setReply(async()=>{started();await wait;return {cursor:{id:0,firstBatch:[]}};});
  const result=post().then(r=>r);
  await ready;
  try { assert.equal((await drop()).statusCode,200); }
  finally { release(); }
  assert.equal((await result).statusCode,409);
  assert.equal((await post()).statusCode,409);
});
