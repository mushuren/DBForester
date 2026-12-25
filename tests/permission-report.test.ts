import assert from "node:assert/strict";
import test from "node:test";
import { Int32, MongoServerError } from "mongodb";
import { readCapabilities } from "../src/core/permission-report.js";
import { classify } from "../src/core/errors.js";
import type { MongoClient } from "mongodb";
import { blocked, collection, database, decide, type PermissionReport } from "../src/shared/permissions.js";
import { deferred, fixture } from "./harness.js";

const grant = {authInfo: {
  authenticatedUsers:[{user:"private-name",db:"private-source",pwd:"never"}],
  authenticatedUserRoles:[{role:"private-role",db:"private-source"}],
  authenticatedUserPrivileges:[
    {resource:{db:"a",collection:"x"},actions:["find","insert"]},
    {resource:{db:"b",collection:""},actions:["listCollections","update"]},
    {resource:{db:"private-db",collection:""},actions:["find"]},
    {resource:{cluster:true},actions:["serverStatus"]},
  ],
}};
function stub(load:()=>Promise<unknown>, calls:string[]) {
  return {db:()=>({command:async (cmd:Record<string,unknown>)=>{
    const name=Object.keys(cmd)[0];
    calls.push(name);
    if(name==="connectionStatus") return load();
    if(name==="hello") return {logicalSessionTimeoutMinutes:30,isWritablePrimary:true,maxWireVersion:25};
    if(name==="buildInfo") return {version:"8.0"};
    if(name==="listCommands") return {commands:{find:{}}};
    throw Error("unexpected command");
  }})} as unknown as MongoClient;
}

test("UX-007 only an explicit direct-shard response restricts a replica member",async()=>{
  const error=new MongoServerError({code:new Int32(13),errmsg:"You are connecting directly to a shard. Connect via a router (mongos)."});
  const denied=new MongoServerError({code:new Int32(13),errmsg:"not authorized"});
  assert.match(classify(error).message,/mongos/);
  assert.doesNotMatch(classify(denied).message,/mongos/);
  for (const issue of [undefined,denied,error]) {
    const calls:string[]=[];
    const client={db:(db:string)=>({command:async(cmd:Record<string,unknown>)=>{
      calls.push(Object.keys(cmd)[0]);
      if (cmd.hello) return {setName:"rs0",isWritablePrimary:true,maxWireVersion:25,logicalSessionTimeoutMinutes:30};
      if (cmd.listCommands) return {commands:{find:{}}};
      if (cmd.buildInfo) return {version:"8.0"};
      assert.equal(db,"books");
      assert.deepEqual(cmd,{listCollections:1,authorizedCollections:true,nameOnly:true,filter:{name:{$in:[]}}});
      if(issue)throw issue;
      return {};
    }})} as unknown as MongoClient;
    const caps=await readCapabilities(client,{status:"confirmed",detected_at:1,authorization:{
      users:[{user:"limited",db:"admin"}],roles:[],privileges:[{resource:{db:"books",collection:"x"},actions:["find"]}],
    }});
    assert.equal(!!caps.directShardRestricted,issue===error);
    assert.deepEqual(calls,["hello","buildInfo","listCommands","listCollections"]);
  }
});

test("UX-007 shared probes never share member decisions, identity or unrequested namespaces",async t=>{
  const f=await fixture(t),cid=f.connection(),calls:string[]=[];
  const client=stub(async()=>grant,calls);
  f.app.connections.get=async()=>client;
  const user=await f.app.auth.add("member","regression-password",false);
  const login=await f.app.auth.login("member","regression-password");
  const ask=(session=login,query="database=a&collection=x")=>f.http.inject({
    method:"GET",url:"/api/connections/"+cid+"/permissions?"+query,headers:f.headers(session),
  });
  assert.equal((await ask()).statusCode,404);
  assert.deepEqual(calls,[]);
  f.app.store.run("INSERT INTO grants VALUES(?,?,?)",cid,user.id,"reader");
  for (const role of ["reader","editor","admin"]) {
    f.app.store.run("UPDATE grants SET role=? WHERE user_id=?",role,user.id);
    const response=await ask();
    assert.equal(response.statusCode,200,response.body);
    assert.match(String(response.headers["cache-control"]),/no-store/);
    assert.doesNotMatch(response.body,/private-|identity|privileges|authenticatedUser|never/);
    const report:PermissionReport=response.json();
    assert.equal(report.role,role);
    assert.match(report.resource_revision!,/^[0-9a-f-]{36}$/);
    const ops=report.operations;
    assert.equal(ops.find.state,"available");
    assert.equal(ops.insert.state,role==="reader"?"denied":"available");
    assert.match(ops.remove.reason!,role==="reader"?/DBForester/:/remove（a.x）/);
    assert.equal(ops.transaction.state,"unsupported");
    assert.equal(ops.serverStatus.state,"available");
    assert.equal(ops.listShards.state,"unsupported");
    assert.equal(ops.tasks.state,role==="admin"?"available":"denied");
  }
  const admin=await ask(f.admin,"database=a&collection=x&targets="+encodeURIComponent('[["b","y"]]'));
  const data:PermissionReport=admin.json();
  assert.equal(data.identity?.users[0].user,"private-name");
  assert.equal(data.identity?.roles[0].role,"private-role");
  assert.doesNotMatch(admin.body,/never/);
  assert.equal(decide(data,{needs:[collection("find"),collection("update","b","y"),database("listCollections","b")]}).state,"available");
  assert.equal(decide(data,{needs:[collection("find","a","y")]}).state,"unknown");
  assert.equal(decide(data,{needs:[collection("find","b","y")]}).state,"denied");
  f.app.store.run("UPDATE connections SET read_only=1 WHERE id=?",cid);
  assert.equal((await ask()).json().operations.insert.state,"readonly");
  assert.deepEqual(calls,["connectionStatus","hello","buildInfo","listCommands"]);
  assert.equal((await ask(login,"targets=%5B%7B%7D%5D")).statusCode,422);
  assert.equal((await ask(login,"node=other")).statusCode,200);
  assert.equal((await ask(login,"refresh=true")).statusCode,200);
  assert.equal(calls.filter(name=>name==="connectionStatus").length,3);
});

test("UX-007 overview skips denied metrics and testing a connection forces a new probe",async t=>{
  const f=await fixture(t),cid=f.connection(),calls:string[]=[];
  f.app.connections.get=async()=>stub(async()=>({authInfo:{...grant.authInfo,authenticatedUserPrivileges:[]}}),calls);
  const base="/api/connections/"+cid,headers=f.headers(f.admin);
  for (let i=0;i<2;i++) {
    const result=await f.http.inject({method:"GET",url:base+"/overview",headers});
    assert.match(result.json().serverStatus.reason,/serverStatus/);
    const test=await f.http.inject({method:"POST",url:base+"/test",headers,payload:{}});
    assert.equal(test.json().ok,true);
  }
  assert.equal(calls.filter(name=>name==="connectionStatus").length,2);
  assert(!calls.includes("serverStatus"));
});

test("UX-007 a failed permission query neither leaks the error nor marks valid actions denied",async t=>{
  const f=await fixture(t), cid=f.connection();
  f.app.connections.get=async()=>stub(async()=>{throw Error("private-name");},[]);
  const response=await f.http.inject({method:"GET",headers:f.headers(f.admin),url:"/api/connections/"+cid+"/permissions"});
  assert.equal(response.statusCode,200);
  assert.doesNotMatch(response.body,/private-name/);
  const data:PermissionReport=response.json();
  assert.equal(data.status,"failed");
  assert(!blocked(data.operations.find));
  assert.equal(data.operations.transaction.state,"unsupported");
});

test("UX-007 a configuration change during the probe prevents stale delivery",async t=>{
  const f=await fixture(t), cid=f.connection(),started=deferred(),release=deferred();
  f.app.connections.get=async()=>stub(async()=>{started.resolve();await release.promise;return grant;},[]);
  const response=f.http.inject({method:"GET",headers:f.headers(f.admin),url:"/api/connections/"+cid+"/permissions"}).then(r=>r);
  await started.promise;
  f.app.store.run("UPDATE connections SET runtime_revision=10 WHERE id=?",cid);
  release.resolve();
  const reply=await response;
  assert.equal(reply.statusCode,409);
  assert.doesNotMatch(reply.body,/private-name/);
});

test("UX-007 a discarded detection does not restore a revoked grant or expose identity",async t=>{
  const f=await fixture(t),cid=f.connection(),started=deferred(),release=deferred();
  let pending=true;
  f.app.connections.get=async()=>stub(async()=>{
    if (!pending) return {authInfo:{...grant.authInfo,authenticatedUserPrivileges:[]}};
    started.resolve();await release.promise;return grant;
  },[]);
  const query=()=>f.http.inject({method:"GET",headers:f.headers(f.admin),
    url:"/api/connections/"+cid+"/permissions?database=a&collection=x"}).then(r=>r);
  const first=query();
  await started.promise;
  f.app.connections.invalidateAuthorization(cid);
  pending=false;
  const second=await query();
  assert.equal(second.statusCode,200);
  assert.equal(second.json().operations.find.state,"denied");
  assert(second.json().cache_for_ms>0 && second.json().cache_for_ms<=60000);
  release.resolve();
  const old=await first;
  assert.equal(old.statusCode,409);
  assert.equal(old.json().error.code,"PERMISSION_CHANGED");
  assert.doesNotMatch(old.body,/private-name/);
  assert.equal((await query()).json().operations.find.state,"denied");
});

test("UX-007 a late platform demotion removes identity before serialization",async t=>{
  const f=await fixture(t),cid=f.connection(),started=deferred(),release=deferred();
  const user=await f.app.auth.add("transient","regression-password",true);
  const login=await f.app.auth.login("transient","regression-password");
  f.app.store.run("INSERT INTO grants VALUES(?,?,?)",cid,user.id,"reader");
  f.app.connections.get=async()=>stub(async()=>{started.resolve();await release.promise;return grant;},[]);
  const request=f.http.inject({method:"GET",headers:f.headers(login),
    url:"/api/connections/"+cid+"/permissions?database=a&collection=x"}).then(r=>r);
  await started.promise;
  f.app.store.run("UPDATE members SET is_admin=0 WHERE id=?",user.id);
  release.resolve();
  const reply=await request;
  assert.equal(reply.statusCode,200);
  assert.doesNotMatch(reply.body,/private-|identity|privileges/);
  assert.equal(reply.json().role,"reader");
  assert.equal(reply.json().operations.insert.state,"denied");
});

test("UX-007 failed MongoDB authentication differs from denied actions and an expired platform login",()=>{
  for(const code of [18,new Int32(18)]){
    const issue=classify(new MongoServerError({code,errmsg:"private-name authentication error"}));
    assert.equal(issue.status,503);
    assert.match(issue.message,/MongoDB 认证失败.*认证数据库/);
    assert.doesNotMatch(issue.message,/private-name/);
  }
  const denied=classify(new MongoServerError({code:13,errmsg:"private-name"}));
  assert.equal(denied.status,403);
  assert.match(denied.message,/访问权限/);
});

test("UX-007 BSON Int32 error codes are recognized for both driver and probe denials",async t=>{
  const f=await fixture(t),cid=f.connection();
  const denied=new MongoServerError({code:new Int32(13),errmsg:"private-name"});
  assert.equal(classify(denied).status,403);
  f.app.connections.get=async()=>stub(async()=>{throw denied;},[]);
  const res=await f.http.inject({method:"GET",url:"/api/connections/"+cid+"/permissions",headers:f.headers(f.admin)});
  assert.equal(res.statusCode,200);
  assert.equal(res.json().status,"unknown");
  assert.doesNotMatch(res.body,/private-name/);
});
