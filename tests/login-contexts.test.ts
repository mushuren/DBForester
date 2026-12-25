import assert from "node:assert/strict";
import test from "node:test";
import type { MongoClient } from "mongodb";
import { fixture } from "./harness.js";

test("BUG-013 logout only releases contexts created by that login, even under the same account", async t => {
  const f = await fixture(t), cid = f.connection();
  const second = await f.app.auth.login("admin", "regression-password");
  let commits = 0, aborted = 0, closed = 0;
  const client = {
    startSession: () => {
      let active = false;
      return {
        startTransaction: () => { active = true; }, inTransaction: () => active,
        commitTransaction: async () => { commits++; active = false; },
        abortTransaction: async () => { aborted++; active = false; },
        endSession: async () => { closed++; },
      };
    },
    db: () => ({
      command: async () => ({ ok: 1, setName: "rs", logicalSessionTimeoutMinutes: 30, maxWireVersion: 25 }),
      runCursorCommand: () => ({ next: async () => ({ n: 1 }), closed: false, close: async () => {} }),
    }),
  } as unknown as MongoClient;
  f.app.connections.get = async () => client;
  const prefix = "/api/connections/" + cid;
  const open = async (session: typeof second, path: string, body: object) => {
    const res = await f.http.inject({ method:"POST", url:prefix+path, headers:f.headers(session), payload: { database:"db", ...body } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().context_id;
  };
  const first = await open(f.admin, "/contexts", {kind:"transaction"});
  await open(second, "/contexts", {kind:"transaction"});
  await open(second, "/execute", {command:{startSession:1}});
  await open(second, "/execute", {command:{find:"items",filter:{}}});
  const shared = await f.http.inject({method:"GET",url:prefix+"/contexts",headers:f.headers(second)});
  assert.equal(shared.json().contexts.length,4);
  assert(shared.json().contexts.some((c:{id:string})=>c.id===first));
  const logout = await f.http.inject({method:"POST",url:"/api/auth/logout",headers:f.headers(second)});
  assert.equal(logout.statusCode,200);
  assert.deepEqual(f.app.engine.status(f.admin.user.id,cid).map(c=>c.id),[first]);
  assert.equal(aborted,1);assert.equal(closed,3);
  await f.app.engine.action(f.admin.user.id,cid,first,"commit");
  assert.equal(commits,1);
  assert.equal(closed,4);
});
