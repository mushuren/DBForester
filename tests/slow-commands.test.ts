import test from "node:test";
import assert from "node:assert/strict";
import { MongoNetworkTimeoutError, type MongoClient } from "mongodb";
import { commandReview, responseFor } from "../src/shared/confirmation.js";
import { connectionReview } from "../src/shared/admin-confirmation.js";
import { Engine } from "../src/core/engine.js";
import { deferred, fixture } from "./harness.js";

test("BUG-027 per-connection communication limits default separately and require review on change", async t => {
  const f = await fixture(t), headers = f.headers(f.admin);
  const create = (timeouts?: unknown) => f.http.inject({method: "POST", url: "/api/connections", headers,
    payload: {name: "limits", uri: "mongodb://127.0.0.1:1", timeouts}});
  const c = (await create()).json().connection;
  assert.deepEqual(c.timeouts, { query: 30, write: 120, structure: 300 });
  for (const invalid of [0, -1, 1.5, 86401]) assert.equal((await create({write:invalid})).statusCode, 422);
  const url = "/api/connections/" + c.id;
  const body = { revision: c.updated_at, name: c.name, timeouts: { query: 45, write: 12, structure: 605 } };
  const rule = connectionReview(c, body);
  assert.equal(rule.level, "click");
  const update = (payload: object) => f.http.inject({method: "PUT", url, headers, payload});
  assert.equal((await update(body)).statusCode,409);
  const saved = (await update({...body, confirmation:responseFor(rule)})).json().connection;
  assert.deepEqual(saved.timeouts, body.timeouts);
  assert.notEqual(saved.runtime_revision,c.runtime_revision);
  assert.equal(connectionReview(saved, body).level,"direct");
  assert.deepEqual(f.app.connections.resolve(c.id).options, {});
});

for (const lost of [false, true]) {
  test("BUG-027 background write keeps its guard until " + (lost ? "a late timeout" : "delivery is confirmed"), async t => {
    const f = await fixture(t), cid = f.connection(), headers = f.headers(f.admin);
    const entered = deferred(), release = deferred();
    let sent = 0;
    f.app.connections.get = async () => ({
      db: () => ({ command: async () => {
        sent++;
        entered.resolve();
        await release.promise;
        if (lost) throw new MongoNetworkTimeoutError("lost");
        return { ok: 1, n: 1 };
      } }),
    }) as unknown as MongoClient;
    const respond = f.app.commands.respond.bind(f.app.commands);
    f.app.commands.respond = (job, pending) => respond(job, pending, 5);
    const input = { database: "db", command: { insert: "demo", documents: [{ x: 1 }] } };
    const confirmation = responseFor(commandReview({ id: cid, name: "Test", updated_at: 1 }, input));
    const prefix = "/api/connections/" + cid;
    const send = () => f.http.inject({ method: "POST", url: prefix + "/execute", headers, payload: { ...input, confirmation } });
    const pending = send().then(r => r);
    let url: string;
    try {
      await entered.promise;
      const reply = await pending;
      assert.equal(reply.statusCode, 202);
      const { operation_id, background, outcome } = reply.json();
      assert.equal(background, true);
      assert.equal(outcome, "pending");
      url = prefix + "/operations/" + operation_id;
      assert.equal((await f.http.inject({ url, headers })).json().state, "running");
      assert.equal((await send()).json().operation_id, operation_id);
      assert.equal(f.app.commands.activity.background, 1);
      assert.throws(() => f.app.commands.assertIdle(cid), { code: "OPERATIONS_ACTIVE" });
      assert.throws(() => f.app.store.assertIdle(), { code: "OPERATIONS_ACTIVE" });
      f.app.store.assertIdle("another");
    } finally { release.resolve(); }
    await f.app.commands.drain();
    const row = (await f.http.inject({ url, headers })).json();
    assert.equal(row.state, lost ? "unknown" : "succeeded");
    assert.equal(row.needs_attention, true);
    assert.equal(sent, 1);
    assert.equal(f.app.commands.activity.background, 0);
    f.app.store.assertIdle();
  });
}

test("BUG-027 cleanup cannot expire a first page while it is still arriving", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const engine = new Engine();
  const entered = deferred(), release = deferred(), events: string[] = [];
  const client = {
    db: () => ({ runCursorCommand: () => ({
      closed: false, close: async () => { events.push("close"); },
      next: async () => { entered.resolve(); await release.promise; events.push("read"); return null; },
    }) }),
    startSession: () => ({ inTransaction: () => false, endSession: async () => { events.push("end"); } }),
  } as unknown as MongoClient;
  const read = engine.execute(client, "u", "connection", "db", { find: "demo", filter: {} }, undefined, undefined, "login");
  await entered.promise;
  try {
    t.mock.timers.tick(301_000);
    assert.equal(engine.status("u", "connection").length, 1);
    await engine.reap();
    assert.deepEqual(events, []);
    const cleanup = engine.invalidateLogin("u", "login");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, []);
    release.resolve();
    await Promise.all([read, cleanup]);
    assert.deepEqual(events, ["read", "close", "end"]);
  } finally {
    release.resolve();
    await read;
    await engine.close();
  }
});

test("BUG-027 stopping while a write waits for its target lock prevents dispatch", async t => {
  const f = await fixture(t), cid = f.connection();
  const entered = deferred(), unlock = deferred();
  let sent = false;
  const job = f.app.operations.run({
    actor: f.admin.user.id, database: "db", connection: f.app.store.access(f.admin.user, cid).connection,
    command: { insert: "demo", documents: [{ _id: "queued" }] },
  }, async ticket => {
    entered.resolve();
    await unlock.promise;
    ticket.start();
    sent = true;
    return { result: { ok: 1, n: 1 } };
  });
  await entered.promise;
  f.app.commands.stop();
  unlock.resolve();
  await assert.rejects(job, { code: "SHUTTING_DOWN", outcome: "failed" });
  assert.equal(sent, false);
  assert.equal(f.app.operations.list(f.admin.user.id, cid, 0).operations[0].state, "failed");
});

test("BUG-027 a slow initial cursor and getMore are observable without losing the original page", async t => {
  const f = await fixture(t), cid = f.connection(), headers = f.headers(f.admin);
  const first = deferred(), next = deferred(), one = deferred(), two = deferred();
  let i = 0;
  f.app.connections.get = async () => ({
    db: () => ({ runCursorCommand: () => ({
      closed: false, close: async () => {},
      next: async () => {
        if (i === 0) { first.resolve(); await one.promise; }
        if (i === 100) { next.resolve(); await two.promise; }
        return i === 101 ? null : { i: i++ };
      },
    }) }),
    startSession: () => ({ inTransaction: () => false, endSession: async () => {} }),
  }) as unknown as MongoClient;
  const route = "/api/connections/" + cid + "/contexts";
  const list = () => f.app.operations.list(f.admin.user.id, cid, 0).operations;
  const active = () => list().filter(r => r.state === "running" && r.code === "SLOW_QUERY").map(r => r.command);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const page = f.http.inject({ method: "POST", url: route, headers,
      payload: { kind: "cursor", database: "db", collection: "demo" } }).then(r => r.json());
    await first.promise;
    t.mock.timers.tick(29_999);
    assert.equal(list().length, 0);
    t.mock.timers.tick(1);
    assert.deepEqual(active(), ["find"]);
    one.resolve();
    const result = await page;
    assert.equal(result.result.documents.length, 100);
    assert.equal(result.result.has_more, true);
    const more = f.http.inject({ method: "POST", url: route + "/" + result.context_id + "/action",
      headers, payload: { action: "next" } }).then(r => r.json());
    await next.promise;
    t.mock.timers.tick(30_000);
    assert.deepEqual(active(), ["getMore"]);
    two.resolve();
    assert.equal((await more).result.documents.length, 1);
    assert.deepEqual(list().map(r => r.state), ["succeeded", "succeeded"]);
    assert.equal(i, 101);
  } finally {
    one.resolve();
    two.resolve();
    t.mock.timers.reset();
  }
});

test("BUG-027 resource discovery respects backpressure while status stays available", async t => {
  const f = await fixture(t), cid = f.connection(), headers = f.headers(f.admin);
  const base = "/api/connections/" + cid;
  const release = deferred();
  let calls = 0;
  f.app.connections.get = async () => {
    calls++;
    return { db: () => ({ command: async () => ({ databases: [] }) }) } as unknown as MongoClient;
  };
  const jobs = Array.from({ length: 12 }, () => f.app.commands.run(cid, () => release.promise));
  try {
    assert.equal(f.app.commands.activity.queued, 8);
    for (const path of ["/databases", "/databases/test/collections", "/capabilities", "/gridfs?database=test"]) {
      const response = await f.http.inject({ url: base + path, headers });
      assert.equal(response.statusCode, 429);
      assert.equal(response.json().error.code, "QUEUE_FULL");
    }
    assert.equal(calls, 0);
    for (const path of ["/operations", "/contexts"])
      assert.equal((await f.http.inject({ url: base + path, headers })).statusCode, 200);
  } finally {
    release.resolve();
    await Promise.all(jobs);
  }
  assert.equal((await f.http.inject({ url: base + "/databases", headers })).statusCode, 200);
  assert.equal(calls, 1);
});

test("BUG-027 a received HTTP body does not cancel a queued connection test", async t => {
  const f = await fixture(t), cid = f.connection(), release = deferred();
  const jobs = Array.from({ length: 4 }, () => f.app.commands.run(cid, () => release.promise));
  let queued = -1;
  f.app.connections.get = async () => ({
    db: () => ({ command: async () => ({ ok: 1, version: "test" }) }),
  }) as unknown as MongoClient;
  // Drain the empty POST after the route has queued. IncomingMessage closes
  // normally while the client is still connected and awaiting its response.
  f.http.addHook("onRequest", async request => {
    request.raw.once("close", () => {
      queued = f.app.commands.activity.queued;
      setImmediate(release.resolve);
    });
    setImmediate(() => request.raw.resume());
  });
  try {
    const address = await f.http.listen({ host: "127.0.0.1", port: 0 });
    const reply = await fetch(address + "/api/connections/" + cid + "/test", {
      method: "POST", headers: f.headers(f.admin), signal: AbortSignal.timeout(5000),
    });
    assert.equal(reply.status, 200, await reply.text());
    assert.equal(queued, 1);
  } finally {
    release.resolve();
    await Promise.all(jobs);
  }
});

test("BUG-027 HTTP inactivity cannot cut off an accepted query before its database timeout", async t => {
  const f = await fixture(t), cid = f.connection();
  // Scale the HTTP idle limit down. The MongoDB command is still well within
  // its own budget. A second command would not be a safe substitute.
  f.http.server.setTimeout(100);
  let calls = 0;
  f.app.connections.get = async () => ({
    db: () => ({ command: async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 350));
      return { ok: 1, n: 27 };
    } }),
  }) as unknown as MongoClient;
  const address = await f.http.listen({ host: "127.0.0.1", port: 0 });
  const response = await fetch(address + "/api/connections/" + cid + "/execute", {
    method: "POST", headers: { ...f.headers(f.admin), "Content-Type": "application/json" },
    body: JSON.stringify({ database: "db", command: { count: "demo" } }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  const { result } = await response.json() as { result: { n: number | { $numberInt: string } } };
  assert.equal(typeof result.n === "number" ? result.n : Number(result.n.$numberInt), 27);
  assert.equal(calls, 1);
});
