import { commandReview, fileReview, responseFor } from '../src/shared/confirmation.js';
import assert from "node:assert/strict";
import test from "node:test";
import type { MongoClient } from "mongodb";
import { Engine } from "../src/core/engine.js";
import { AppError } from "../src/core/errors.js";
import { deferred, fixture } from "./harness.js";

test("queued user writes recheck sessions, grants and connection state", async (t) => {
  const f = await fixture(t), cid = f.connection();
  let dispatched = 0;
  f.app.connections.get = async () => ({ db: () => ({ command: async () => { dispatched++; return { ok: 1 }; } }) }) as unknown as MongoClient;
  f.app.groups.guard = async () => {};
  for (const change of ["unchanged", "grant", "disabled", "admin", "logout", "readonly", "connection"]) {
    await t.test(change, async () => {
      const member = await f.app.auth.add("case-" + change, "regression-password", change === "admin");
      f.app.store.run("INSERT INTO grants VALUES (?,?,?)", cid, member.id, "admin");
      f.app.store.run("UPDATE connections SET read_only=0,updated_at=1 WHERE id=?", cid);
      const session = await f.app.auth.login("case-" + change, "regression-password");
      const release = deferred(), queued = deferred();
      const run = f.app.groups.locks.run.bind(f.app.groups.locks);
      const blocker = run(cid, () => release.promise);
      f.app.groups.locks.run = (key, operation) => { queued.resolve(); return run(key, operation); };
      const before = dispatched;
      const request = f.http.inject({ method: "POST", url: `/api/connections/${cid}/execute`,
        headers: f.headers(session), payload: { database: "admin", confirmation: responseFor(commandReview({id:cid,name:'Test',updated_at:1},{database:'admin',command:{createUser:'queued',pwd:'secret',roles:[]}}),'queued'), command: { createUser: "queued", pwd: "secret", roles: [] } } });
      const response = request.then((value) => value);
      try {
        await Promise.race([queued.promise, response.then((result) => { throw new Error("Rejected before queue: " + result.body); })]);
        if (change === "grant") f.app.store.run("UPDATE grants SET role='reader' WHERE user_id=?", member.id);
        if (change === "disabled") f.app.store.run("UPDATE members SET disabled=1 WHERE id=?", member.id);
        if (change === "admin") {
          f.app.store.run("UPDATE members SET is_admin=0 WHERE id=?", member.id);
          f.app.store.run("DELETE FROM grants WHERE user_id=?", member.id);
        }
        if (change === "logout") f.app.auth.logout(session.secret);
        if (change === "readonly") f.app.store.run("UPDATE connections SET read_only=1,updated_at=2 WHERE id=?", cid);
        if (change === "connection") f.app.store.run("UPDATE connections SET updated_at=2 WHERE id=?", cid);
      } finally { release.resolve(); f.app.groups.locks.run = run; }
      await blocker;
      const result = await response;
      assert.equal(result.statusCode, change === "unchanged" ? 200 : change === "grant" || change === "readonly" ? 403 : change === "connection" ? 409 : change === "admin" ? 404 : 401, result.body);
      assert.equal(dispatched - before, change === "unchanged" ? 1 : 0);
    });
  }
});

test("permissions are checked again after asynchronous connection acquisition", async (t) => {
  const f = await fixture(t), cid = f.connection();
  let dispatched = false;
  f.app.connections.get = async () => {
    f.app.store.run("UPDATE connections SET read_only=1 WHERE id=?", cid);
    return { db: () => ({ command: async () => { dispatched = true; return { ok: 1 }; } }) } as unknown as MongoClient;
  };
  const result = await f.http.inject({ method: "POST", url: `/api/connections/${cid}/execute`, headers: f.headers(f.admin), payload: { database: "test", confirmation: responseFor(commandReview({id:cid,name:'Test',updated_at:1},{database:'test',command:{insert:'items',documents:[{a:1}]}})), command: { insert: "items", documents: [{ a: 1 }] } } });
  assert.equal(result.statusCode, 403, result.body);
  assert.equal(dispatched, false);
});

test("session writes and transaction commits recheck permission after their context queue", async () => {
  for (const action of ["execute", "commit", "command-commit"]) {
    const engine = new Engine(), entered = deferred(), release = deferred();
    let writes = 0, allowed = true;
    const client = {
      startSession: () => ({ startTransaction() {}, inTransaction: () => action !== "execute", abortTransaction: async () => {}, endSession: async () => {}, commitTransaction: async () => { writes++; } }),
      db: () => ({ command: async (command: Record<string, unknown>) => {
        if (command.ping) { entered.resolve(); await release.promise; }
        else writes++;
        return { ok: 1 };
      } }),
    } as unknown as MongoClient;
    const context = await engine.create(client, "actor", "cid", "test", action === "execute" ? "session" : "transaction");
    try {
      const first = engine.execute(client, "actor", "cid", "test", { ping: 1 }, context.context_id);
      await entered.promise;
      const check = () => { if (!allowed) throw new AppError(403, "READ_ONLY", "revoked"); };
      const pending = action === "commit"
        ? engine.action("actor", "cid", context.context_id, "commit", check)
        : engine.execute(client, "actor", "cid", "test", action === "execute" ? { insert: "items", documents: [{ a: 1 }] } : { commitTransaction: 1 }, context.context_id, check);
      const rejected = assert.rejects(pending, { code: "READ_ONLY" });
      allowed = false;
      release.resolve();
      await first;
      await rejected;
      assert.equal(writes, 0);
    } finally { release.resolve(); await engine.close(); }
  }
});

test("context status stays actor scoped and creation rechecks permission after connecting", async t => {
  const f=await fixture(t),cid=f.connection();let allocations=0;
  const client={startSession:()=>{allocations++;return {inTransaction:()=>false,endSession:async()=>{},startTransaction(){}};}} as unknown as MongoClient;
  f.app.connections.get=async()=>client;
  const created=await f.http.inject({method:"POST",url:`/api/connections/${cid}/contexts`,headers:f.headers(f.admin),payload:{kind:"session",database:"origin"}});
  assert.equal(created.statusCode,200,created.body);
  const mine=await f.http.inject({method:"GET",url:`/api/connections/${cid}/contexts`,headers:f.headers(f.admin)});
  assert.equal(mine.json().contexts[0].id,created.json().context_id);assert.equal(allocations,1);
  const member=await f.app.auth.add("context-reader","regression-password",false);
  f.app.store.run("INSERT INTO grants VALUES (?,?,?)",cid,member.id,"reader");
  const reader=await f.app.auth.login("context-reader","regression-password");
  const other=await f.http.inject({method:"GET",url:`/api/connections/${cid}/contexts`,headers:f.headers(reader)});
  assert.equal(other.statusCode,200);assert.deepEqual(other.json().contexts,[]);
  f.app.store.run("DELETE FROM grants WHERE user_id=?",member.id);
  const revoked=await f.http.inject({method:"GET",url:`/api/connections/${cid}/contexts`,headers:f.headers(reader)});
  assert.equal(revoked.statusCode,404);
  f.app.connections.get=async()=>{f.app.store.run("UPDATE connections SET read_only=1 WHERE id=?",cid);return client;};
  const blocked=await f.http.inject({method:"POST",url:`/api/connections/${cid}/contexts`,headers:f.headers(f.admin),payload:{kind:"transaction",database:"origin"}});
  assert.equal(blocked.statusCode,403,blocked.body);assert.equal(allocations,1);
});

test("GridFS deletion rechecks the session after resolving the actual filename", async t => {
  const f = await fixture(t), cid=f.connection();
  let deleted=false;
  const collection={
    find:()=>({ next:async()=>{ f.app.auth.logout(f.admin.secret); return {filename:'file.txt'}; } }),
    deleteOne:async()=>{deleted=true; return {deletedCount:1};},
  };
  f.app.connections.get=async()=>({ db:()=>({collection:()=>collection}) }) as unknown as MongoClient;
  const rule = fileReview({id:cid,name:'Test',updated_at:1},'db','fs','file.txt','doc');
  const res=await f.http.inject({method:'DELETE',url:'/api/connections/'+cid+'/gridfs/%22doc%22?database=db',
    headers:f.headers(f.admin),payload:{confirmation:responseFor(rule,'file.txt')}});
  assert.equal(res.statusCode,401,res.body);
  assert.equal(deleted,false);
});
