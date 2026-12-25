import test from "node:test";
import assert from "node:assert/strict";
import { Int32, MongoServerError, type MongoClient } from "mongodb";
import { fixture } from "./harness.js";

test("UX-007 collection-only grants list authorized names and suppress unauthorized database statistics",async t=>{
  const f=await fixture(t),cid=f.connection(),options:unknown[]=[];
  const get=(suffix:string)=>f.http.inject({method:"GET",url:"/api/connections/"+cid+"/databases"+suffix,headers:f.headers(f.admin)});
  let failFull=false,closed=0;
  f.app.connections.get=async()=>({db:()=>({
    command:async (cmd:Record<string,unknown>)=>{
      if(cmd.connectionStatus)return {authInfo:{authenticatedUsers:[{user:"example",db:"a"}],authenticatedUserRoles:[],
        authenticatedUserPrivileges:[
          {resource:{db:"a",collection:"visible"},actions:["find"]},
          {resource:{db:"b",collection:""},actions:["dbStats","listCollections"]},
        ]}};
      assert.deepEqual(cmd,{listDatabases:1,nameOnly:true,authorizedDatabases:true});
      return {databases:[{name:"a"},{name:"b"}]};
    },
    listCollections:(_:unknown,opts:{nameOnly:boolean})=>{
      options.push(opts);
      return {
        async *[Symbol.asyncIterator](){
          if(failFull&&!opts.nameOnly)throw new MongoServerError({code:new Int32(13),errmsg:"denied"});
          yield {name:"visible",type:"collection"};
        },
        close:async()=>{closed++;},
      };
    },
  })}) as unknown as MongoClient;
  assert.deepEqual((await get("")).json().databases,[{name:"a",stats_allowed:false},{name:"b"}]);
  assert.equal((await get("/admin/collections")).json().restricted,true);
  assert.deepEqual(options,[]);
  assert.equal((await get("/a/collections")).json().names_only,true);
  assert.equal((await get("/b/collections")).json().names_only,false);
  failFull=true;
  assert.equal((await get("/b/collections")).json().names_only,true);
  const limited={nameOnly:true,authorizedCollections:true},full={nameOnly:false};
  assert.deepEqual(options,[limited,full,full,limited]);
  assert.equal(closed,4);
});

test("UX-002 authorized collection names use literal search without leaking configuration",async t=>{
  const f=await fixture(t),cid=f.connection();
  const get=(query:string)=>f.http.inject({method:"GET",url:"/api/connections/"+cid+"/databases/a/collections?"+query,headers:f.headers(f.admin)});
  let listed=0,closed=0;
  f.app.connections.get=async()=>({db:()=>({
    command:async()=>({authInfo:{authenticatedUsers:[{user:"fixture",db:"a"}],authenticatedUserRoles:[],
      authenticatedUserPrivileges:[{resource:{db:"a",collection:""},actions:["listCollections"]}]}}),
    listCollections:(filter:{name?:RegExp},options:unknown)=>{
      assert.deepEqual(options,{nameOnly:true,authorizedCollections:true});
      listed++;
      return {
        async *[Symbol.asyncIterator](){
          for(let i=0;i<10003;i++){
            const name=i<10002?"books."+i:"Other.[a]+";
            if(!filter.name||filter.name.test(name))yield {name,type:"collection",options:{secret:"excluded"}};
          }
        },
        close:async()=>{closed++;},
      };
    },
  })}) as unknown as MongoClient;
  const first=(await get("names_only=true")).json();
  assert.equal(first.has_more,true);assert.equal(first.collections.length,10000);
  assert.deepEqual(first.collections[0],{name:"books.0",type:"collection"});
  const filtered=(await get("search="+encodeURIComponent("other.[a]+"))).json();
  assert.deepEqual(filtered,{names_only:true,has_more:false,collections:[{name:"Other.[a]+",type:"collection"}]});
  for(const q of ["search=%00","search="+"a".repeat(256)])assert.equal((await get(q)).statusCode,422);
  assert.equal(listed,2);assert.equal(closed,2);
});
