import assert from "node:assert/strict";
import test from "node:test";
import { Long, MongoServerError, type MongoClient } from "mongodb";
import { fixture } from "./harness.js";

test("database stats allow authorized readers, preserve BSON counts and expose only list metrics", async (t) => {
  const f = await fixture(t), cid = f.connection();
  const member = await f.app.auth.add("stats-reader", "regression-password", false);
  const session = await f.app.auth.login("stats-reader", "regression-password");
  const name = "报表_01";
  const url = `/api/connections/${cid}/databases/${encodeURIComponent(name)}/stats`;
  const get = () => f.http.inject({ method: "GET", url, headers: f.headers(session) });
  let calls = 0;
  f.app.connections.get = async (id) => {
    calls++;
    assert.equal(id, cid);
    return { db: (database: string) => ({
      async command(body: object, options: { signal: AbortSignal }) {
        assert.equal(database, name);
        assert.deepEqual(body, { dbStats: 1, maxTimeMS: 5000 });
        assert.equal(options.signal.aborted, false);
        return { collections: 2, objects: Long.MAX_VALUE, storageSize: 4096, indexSize: 0, fsTotalSize: 9999, raw: {} };
      },
    }) } as unknown as MongoClient;
  };
  assert.equal((await f.http.inject({ method: "GET", url })).statusCode, 401);
  assert.equal((await get()).statusCode, 404);
  assert.equal(calls, 0);
  f.app.store.run("UPDATE connections SET read_only=1 WHERE id=?", cid);
  f.app.store.run("INSERT INTO grants VALUES (?,?,?)", cid, member.id, "reader");
  const result = await get();
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(result.json(), {
    collections: { $numberInt: "2" }, objects: { $numberLong: "9223372036854775807" },
    storageSize: { $numberInt: "4096" }, indexSize: { $numberInt: "0" },
  });
  assert.equal(calls, 1);
});

test("database stats distinguish MongoDB permission errors and timeouts without leaking details", async (t) => {
  const f = await fixture(t), cid = f.connection();
  for (const [code, status] of [[13, 403], [50, 504], [26, 503]]) {
    f.app.connections.get = async () => ({ db: () => ({
      async command() { throw new MongoServerError({ code, errmsg: "private server details" }); },
    }) }) as unknown as MongoClient;
    const result = await f.http.inject({
      method: "GET", url: `/api/connections/${cid}/databases/admin/stats`, headers: f.headers(f.admin),
    });
    assert.equal(result.statusCode, status, result.body);
    assert.doesNotMatch(result.body, /private server details/);
    if (status === 504) assert.equal(result.json().error.code, "DATABASE_STATS_TIMEOUT");
  }
});
