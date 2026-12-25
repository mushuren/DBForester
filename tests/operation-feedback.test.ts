import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MongoNetworkError, type MongoClient, type Document } from "mongodb";
import { commandReview, responseFor } from "../src/shared/confirmation.js";
import { BulkProgress, classicCounts } from "../src/core/write-counts.js";
import { fixture } from "./harness.js";

async function submit(f: Awaited<ReturnType<typeof fixture>>, cid:string, command:Document) {
  const request = {database:"admin",command}, operation_id=randomUUID();
  const rule=commandReview({id:cid,name:"Test",updated_at:1},request);
  const base="/api/connections/"+cid;
  const response=await f.http.inject({method:"POST",url:base+"/execute",headers:f.headers(f.admin),
    payload:{...request,operation_id,confirmation:responseFor(rule,rule.expected,true)}});
  const get=async()=> (await f.http.inject({method:"GET",url:base+"/operations/"+operation_id,headers:f.headers(f.admin)})).json();
  return {operation_id,response,get};
}

test("UX-013 receipts keep only safe codes and operation counts, and remain readable without diagnostic fields",async t=>{
  const f=await fixture(t), cid=f.connection();
  const secret="private-key-content";
  f.app.connections.get=async()=>({db:()=>({command:async()=>({ok:1,n:1,
    writeErrors:[{index:1,code:11000,errmsg:secret,errInfo:{bad:secret},keyValue:{id:secret}}]})})}) as unknown as MongoClient;
  const {response,get,operation_id}=await submit(f,cid,{insert:"items",documents:[{_id:1},{_id:secret},{_id:3}]});
  assert.equal(response.json().outcome,"partial");
  const row=await get();
  assert.equal(row.operation_id,operation_id);
  assert.equal(row.state,"partial");
  assert.equal(row.mongo_code,11000);
  assert.deepEqual(row.counts,{total:3,succeeded:1,failed:1,unattempted:1});
  assert.deepEqual(row.failed_indices,[1]);
  assert.doesNotMatch(response.body+JSON.stringify(row),/private-key-content|keyValue|errInfo/);
  f.app.store.run("UPDATE operations SET summary=? WHERE operation_id=?",JSON.stringify({counts:{total:3}}),operation_id);
  assert.deepEqual((await get()).counts,{total:3});
});

function mockCursor(rows:Document[],fail=false) {
  let i=0;
  return {db:()=>({runCursorCommand:()=>({closed:false,close:async()=>{},
    next:async()=>{if(fail&&i>=rows.length)throw new MongoNetworkError("private-error");return rows[i++]??null;},
  })}),startSession:()=>({inTransaction:()=>false,endSession:async()=>{}})} as unknown as MongoClient;
}
const bulk=(n:number)=>({bulkWrite:1,nsInfo:[{ns:"db.items"}],ops:Array.from({length:n},(_,i)=>({insert:0,document:{_id:i}}))});
test("UX-013 bulk defaults match full cursor results and ordered failure leaves unattempted operations",async t=>{
  const f=await fixture(t), cid=f.connection();
  f.app.connections.get=async()=>mockCursor([{ok:1,idx:0},{ok:0,idx:1,code:11000,errmsg:"private-error",errInfo:{doc:1}}]);
  const {response,get}=await submit(f,cid,bulk(3));
  assert.equal(response.json().outcome,"partial");
  assert.equal(response.json().result.errors_only,false);
  assert.deepEqual((await get()).counts,{total:3,succeeded:1,failed:1,unattempted:1,reported:2});
  assert.doesNotMatch(response.body,/private-error|errInfo/);
});

test("UX-013 unread or inconsistent bulk items cannot become successful and errors reference the original receipt",async t=>{
  const f=await fixture(t), cid=f.connection();
  f.app.connections.get=async()=>mockCursor(Array.from({length:100},(_,idx)=>({ok:1,idx})),true);
  const {response,get,operation_id}=await submit(f,cid,bulk(103));
  const action=await f.http.inject({method:"POST",url:"/api/connections/"+cid+"/contexts/"+response.json().context_id+"/action",
    headers:f.headers(f.admin),payload:{action:"next"}});
  assert.equal(action.json().operation_id,operation_id);
  assert.doesNotMatch(action.body,/private-error/);
  const row=await get();
  assert.equal(row.state,"unknown");
  assert.equal(row.counts.unknown,3);
  assert.equal(row.counts.succeeded,100);
  f.app.connections.get=async()=>mockCursor([{ok:1,idx:0},{ok:1,idx:0}]);
  const duplicate=await submit(f,cid,bulk(2));
  assert.equal(duplicate.response.json().outcome,"unknown");
  assert.equal((await duplicate.get()).state,"unknown");
});

test("UX-013 an interrupted first bulk page retains confirmed items and never returns raw error content",async t=>{
  const f=await fixture(t), cid=f.connection();
  f.app.connections.get=async()=>mockCursor([
    {ok:1,idx:0},{ok:0,idx:1,code:121,errmsg:"private-error",errInfo:{doc:"private-content"}},
  ],true);
  const {response,get}=await submit(f,cid,{...bulk(5),ordered:false});
  const row=await get();
  assert.equal(row.state,"unknown");
  assert.deepEqual(row.counts,{total:5,reported:2,succeeded:1,failed:1,unattempted:0,unknown:3});
  assert.deepEqual(row.failed_indices,[1]);
  assert.deepEqual(response.json().error.details.operationCounts,row.counts);
  assert.doesNotMatch(response.body+JSON.stringify(row),/private-|errInfo/);
});

test("UX-013 errorsOnly keeps undisclosed success details separate from unread results",()=>{
  const cursor=new BulkProgress({...bulk(5),errorsOnly:true,ordered:false});
  const page=cursor.page([{idx:3,ok:0,code:121}],true);
  assert.deepEqual(page.operationCounts,{total:5,reported:1,failed:1,unattempted:0,unknown:4});
  const final=cursor.page([{idx:0,ok:0,code:11000}],false);
  assert.deepEqual(final.operationCounts,{total:5,reported:2,failed:2,unattempted:0,unreported:3});
  assert.equal(final.outcome,"partial");
  const ordered=new BulkProgress({...bulk(5),errorsOnly:true});
  assert.deepEqual(ordered.page([{idx:2,ok:0}],false).operationCounts,
    {total:5,reported:1,failed:1,unattempted:2,unreported:2});
});

test("UX-013 affected documents are not operation counts, especially for multi writes",()=>{
  assert.deepEqual(classicCounts({update:"items",updates:[{multi:true},{multi:false},{}]},{n:20},[{index:1}]),
    {total:3,succeeded:1,failed:1,unattempted:1});
  assert.deepEqual(classicCounts({delete:"items",ordered:false,deletes:[{limit:1},{limit:1}]},{n:0},[{index:0}]),
    {total:2,succeeded:1,failed:1,unattempted:0});
  assert.equal(classicCounts({update:"items",updates:[{multi:true}]},{n:2},[{index:0}]),undefined);
  assert.equal(classicCounts({delete:"items",deletes:[{limit:0}]},{n:0},[{index:0}]),undefined);
});
