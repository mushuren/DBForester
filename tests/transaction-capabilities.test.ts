import test from "node:test";
import assert from "node:assert/strict";
import type { MongoClient } from "mongodb";
import { fixture } from "./harness.js";

test("BUG-019 creation checks current transaction support before starting a session", async t => {
  const f = await fixture(t), cid = f.connection(), prefix = "/api/connections/" + cid;
  let started = 0;
  const session = { logicalSessionTimeoutMinutes: 30, maxWireVersion: 25 };
  let hello: Record<string,unknown> | undefined = session;
  const client = {
    db: () => ({ command: async (cmd:{hello?:number}) => {
      if (cmd.hello && !hello) throw Error("unavailable");
      return cmd.hello ? hello : {version:"8.0"};
    } }),
    startSession: () => { started++; return {inTransaction:()=>true, startTransaction(){}, abortTransaction:async()=>{},endSession:async()=>{}}; },
  } as unknown as MongoClient;
  f.app.connections.get = async () => client;
  const open = (kind = "transaction") => f.http.inject({
    method:"POST",url:prefix+"/contexts",headers:f.headers(f.admin),payload:{database:"db",kind},
  });
  const capabilities = () => f.http.inject({method:"GET",url:prefix+"/capabilities",headers:f.headers(f.admin)});
  assert.equal((await open()).statusCode,422);
  assert.equal((await capabilities()).json().transactions.supported,false);
  hello = {setName:"rs", maxWireVersion:25};
  assert.equal((await open()).statusCode,422);
  hello = undefined;
  assert.equal((await open()).statusCode,503);
  assert.equal(started,0);
  assert.equal((await open("session")).statusCode,200);
  for (const topology of [{setName:"rs"},{msg:"isdbgrid"}]) {
    hello = {...session,...topology};
    assert.equal((await capabilities()).json().transactions.supported,true);
    assert.equal((await open()).statusCode,200);
  }
  assert.equal(started,3);
});
