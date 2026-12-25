import assert from 'node:assert/strict';
import test from 'node:test';
import { Long, type Document, type MongoClient } from 'mongodb';
import { previewCommand } from '../src/shared/preview.js';
import { fixture } from './harness.js';

test('UX-004 preview requires a fixed read and current target and never retains a cursor', async t => {
  const f=await fixture(t), cid=f.connection(), headers=f.headers(f.admin);
  const base='/api/connections/'+cid;
  const target=await f.http.inject({url:base+'/document-target?database=db&collection=books',headers});
  const target_revision=target.json().revision;
  const command=previewCommand('books');
  const post=(extra:Document={})=>f.http.inject({method:'POST',url:base+'/execute',headers,
    payload:{database:'db',document_preview:true,command,target_revision,connection_revision:1,...extra}});
  const calls:Document[]=[];
  let firstBatch:Document[]=[{title:'a'.repeat(2200000)},{title:'b'.repeat(2200000)}];
  f.app.connections.get=async()=>({db:()=>({command:async (cmd:Document,options:Document)=>{
    assert.ok(options.signal instanceof AbortSignal);
    calls.push(cmd);return {cursor:{id:Long.ZERO,firstBatch}};
  }})} as unknown as MongoClient);
  for (const extra of [{target_revision:undefined},{connection_revision:undefined},{context_id:'other'},
    {command:{...command,filter:{a:2}}},{command:{...command,limit:100}},{command:{...command,sort:{x:1}}},
    {command:{...command,singleBatch:false}},{command:{delete:'books',deletes:[{q:{},limit:0}]}}])
    assert.equal((await post(extra)).statusCode,422);
  assert.equal((await post({target_revision:'old'})).statusCode,409);
  assert.equal((await post({connection_revision:2})).statusCode,409);
  assert.equal(calls.length,0);
  const response=await post();
  assert.equal(response.statusCode,200,response.body.slice(0,120));
  assert.equal(response.json().context_id,undefined);
  assert.equal(response.json().result.documents.length,1);
  assert.equal(response.json().result.has_more,false);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{...command,maxTimeMS:calls[0].maxTimeMS});
  firstBatch=[];
  assert.deepEqual((await post()).json().result.documents,[]);
  firstBatch=Array.from({length:26},()=>({}));
  assert.equal((await post()).statusCode,502);
  assert.deepEqual(f.app.store.all('SELECT * FROM query_history'),[]);
});
