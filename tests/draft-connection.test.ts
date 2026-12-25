import { strict as assert } from "node:assert";
import test from "node:test";
import { MongoClient, MongoServerError } from "mongodb";
import { fixture } from "./harness.js";

const url="/api/connections/test-draft";
const uri="mongodb://synthetic:secret-test@127.0.0.1:1";
test("UX-001 only platform admins can test, no saved connection, audit payload or pool entry is needed", async t=>{
  const f=await fixture(t);
  await f.app.auth.add("reader","regression-password",false);
  const reader=await f.app.auth.login("reader","regression-password");
  const probe=(payload:object,user=f.admin)=>f.http.inject({method:"POST",url,headers:f.headers(user),payload});
  assert.equal((await probe({uri},reader)).statusCode,403);
  assert.equal((await probe({uri,options:{w:0}})).statusCode,422);
  assert.equal((await probe({})).statusCode,422);
  assert.equal((await probe({uri,revision:1})).statusCode,422);
  const calls:string[]=[];
  const db=t.mock.method(MongoClient.prototype,"db",()=>({command:async(c:Record<string,number>)=>{
    calls.push(Object.keys(c)[0]);
    return c.hello ? {msg:"isdbgrid",private:"secret-test"} : {version:"8.0.38"};
  }}));
  const close=t.mock.method(MongoClient.prototype,"close",async()=>{});
  const success=await probe({uri});
  assert.equal(success.statusCode,200,success.body);
  assert.deepEqual(success.json(),{ok:true,version:"8.0.38",topology:"sharded"});
  assert.deepEqual(calls,["hello","buildInfo"]);
  const temporary=db.mock.calls[0].this;
  assert.ok(close.mock.calls.some(call=>call.this===temporary));
  assert.equal(f.app.store.get("SELECT id FROM connections"),undefined);
  assert.equal(f.app.store.state("connection_order"),undefined);
  db.mock.mockImplementation(()=>({command:async()=>{throw new MongoServerError({code:18,errmsg:uri});}}));
  const denied=await probe({uri});
  assert.equal(denied.statusCode,503);
  assert.equal(denied.json().error.diagnostic.category,"authentication");
  assert.doesNotMatch(denied.body,/secret-test|synthetic/);
  assert.ok(close.mock.calls.some(call=>call.this===db.mock.calls.at(-1)?.this));
});

test("UX-001 editing reuses only the matching saved revision and rejects results after reconfiguration",async t=>{
  const f=await fixture(t),headers=f.headers(f.admin);
  const c=(await f.http.inject({method:"POST",url:"/api/connections",headers,
    payload:{name:"test",uri,options:{auth:{username:"synthetic",password:"secret-test"}}}})).json().connection;
  const probe=(payload:object)=>f.http.inject({method:"POST",url,headers,payload});
  const target={connection_id:c.id,revision:c.updated_at,options:c.options};
  assert.equal((await probe({...target,revision:0})).statusCode,409);
  let change=false;
  t.mock.method(MongoClient.prototype,"db",function(this:MongoClient){
    assert.equal(this.options.credentials?.password,"secret-test");
    return {command:async(c:Record<string,number>)=>{
      if(change && c.hello)f.app.store.run("UPDATE connections SET updated_at=updated_at+1");
      return c.hello?{setName:"synthetic"}:{version:"8.0.38"};
    }};
  });
  const result=await probe(target);
  assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().topology,"replica_set");
  assert.doesNotMatch(result.body,/secret-test|synthetic/);
  assert.equal(f.app.connections.resolve(c.id).updated_at,c.updated_at);
  change=true;
  assert.equal((await probe(target)).statusCode,409);
});
