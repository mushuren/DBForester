import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MongoNetworkError, type Document, type MongoClient } from "mongodb";
import { commandReview, responseFor } from "../src/shared/confirmation.js";
import { guardedReplacement } from "../src/shared/document-compare.js";
import { deferred, fixture } from "./harness.js";

test("BUG-026 simultaneous requests, lost replies and stale verification never cause an extra write", async t => {
  const f = await fixture(t), cid = f.connection(), headers = f.headers(f.admin);
  const base = "/api/connections/" + cid, enter = deferred(), release = deferred();
  const original = { _id: "private-key", title: "private-original" };
  const draft = { ...original, title: "private-draft" };
  let writes = 0, current: Document | undefined = original;
  f.app.connections.get = async () => ({
    db: () => ({
      command: async () => {
        writes++; enter.resolve(); await release.promise;
        current = draft;
        throw new MongoNetworkError("lost reply");
      },
      collection: () => ({ find: () => ({ toArray: async () => current ? [current] : [] }) }),
    }),
  }) as unknown as MongoClient;
  const request = { database: "db", command: guardedReplacement("books", original, draft) };
  const rule = commandReview({ id: cid, name: "Test", updated_at: 1 }, request);
  const submit = (operation_id: string) => f.http.inject({ method: "POST", url: base + "/execute", headers,
    payload: { ...request, confirmation: responseFor(rule, rule.expected, true), operation_id } });
  const id = randomUUID(), path = base + "/operations/" + id;
  const read = async () => (await f.http.inject({ method: "GET", url: path, headers })).json();
  const action = async (name: string, payload = {}) =>
    f.http.inject({ method: "POST", url: path + "/" + name, headers, payload });
  const first = submit(id).then(r => r);
  try {
    await Promise.race([enter.promise, first.then(r => { throw Error(r.body); })]);
    assert.equal((await read()).state, "running");
    for (const key of [id, randomUUID()]) {
      const duplicate = await submit(key);
      assert.equal(duplicate.statusCode, 409);
      assert.equal(duplicate.json().operation_id, id);
    }
  } finally { release.resolve(); }
  const lost = await first;
  assert.equal(lost.json().outcome, "unknown");
  assert.equal(lost.json().operation_id, id);
  assert.equal((await read()).state, "unknown");
  assert.equal((await action("resolve", { confirm: true })).statusCode, 409);
  const match = (await action("verify")).json();
  assert.equal(match.evidence, "expected");
  assert.equal(match.state, "unknown");
  current = original;
  assert.equal((await action("verify")).json().evidence, "original");
  current = { ...draft, title: "someone else" };
  const changed = (await action("verify")).json();
  assert.equal(changed.evidence, "different");
  assert.equal(changed.state, "unknown");
  assert.equal((await action("resolve", { confirm: true, review: match.review })).statusCode, 409);
  assert.equal((await submit(randomUUID())).statusCode, 409);
  const rows = f.app.store.all("SELECT * FROM operations");
  assert.doesNotMatch(JSON.stringify(rows), /private-|someone else|lost reply/);
  assert.equal((await action("resolve", { confirm: true, review: changed.review })).statusCode, 200);
  assert.equal((await submit(id)).statusCode, 409);
  assert.equal(writes, 1);
});

test("BUG-026 an operation ID is single-use even after success or restart", async t => {
  const f = await fixture(t), cid = f.connection(), headers = f.headers(f.admin);
  let writes = 0;
  f.app.connections.get = async () => ({ db: () => ({ command: async () => {
    writes++; return { ok: 1, n: 1 };
  } }) }) as unknown as MongoClient;
  const base = "/api/connections/" + cid, operation_id = randomUUID();
  const request = { database: "db", command: { insert: "books", documents: [{ title: "sensitive" }] } };
  const rule = commandReview({ id: cid, name: "Test", updated_at: 1 }, request);
  const send = (id = operation_id) => f.http.inject({ method: "POST", headers, url: base + "/execute",
    payload: { ...request, operation_id: id, confirmation: responseFor(rule, rule.expected, true) } });
  assert.equal((await send()).json().operation_id, operation_id);
  assert.equal((await send()).statusCode, 409);
  const get = async () => (await f.http.inject({ method: "GET", url: base + "/operations/" + operation_id, headers })).json();
  assert.equal((await get()).state, "succeeded");
  assert.equal((await send(randomUUID())).statusCode, 409);
  f.app.store.run("UPDATE operations SET state='running'");
  await f.app.initialize();
  assert.equal((await get()).state, "unknown");
  assert.equal((await send(randomUUID())).statusCode, 409);
  f.app.store.run("UPDATE operations SET state='queued'");
  await f.app.initialize();
  assert.equal((await get()).state, "failed");
  assert.equal((await send()).statusCode, 409);
  assert.equal(writes, 1);
});

test("BUG-026 restricts receipts by user and connection, and never probes a changed deployment", async t => {
  const f = await fixture(t), cid = f.connection(), other = f.connection("another"), headers = f.headers(f.admin);
  const user = await f.app.auth.add("report-reader", "regression-password", false);
  f.app.store.run("INSERT INTO grants VALUES (?,?,?)", cid, user.id, "admin");
  const login = await f.app.auth.login(user.username, "regression-password");
  let calls = 0;
  f.app.connections.get = async () => ({ db: () => ({ command: async () => {
    calls++;
    return { ok: 1, n: 1, writeConcernError: { code: 64 } };
  } }) }) as unknown as MongoClient;
  const base = "/api/connections/" + cid, operation_id = randomUUID();
  const request = { database: "db", command: { insert: "items", documents: [{ _id: "never-return" }] } };
  const rule = commandReview({ id: cid, name: "Test", updated_at: 1 }, request);
  const lost = await f.http.inject({ method: "POST", url: base + "/execute", headers, payload: {
    ...request, operation_id, confirmation: responseFor(rule, rule.expected, true),
  } });
  assert.equal(lost.json().outcome, "unknown");
  const url = base + "/operations/" + operation_id;
  assert.equal((await f.http.inject({ method: "GET", url, headers: f.headers(login) })).statusCode, 404);
  assert.equal((await f.http.inject({ method: "GET", url: "/api/connections/" + other + "/operations/" + operation_id, headers })).statusCode, 404);
  for (const name of ["verify", "received", "resolve"]) {
    const res = await f.http.inject({ method: "POST", url: url + "/" + name, headers: f.headers(login),
      payload: name === "resolve" ? { confirm: true } : {} });
    assert.equal(res.statusCode, 404);
  }
  f.app.store.run("UPDATE connections SET runtime_revision=2 WHERE id=?", cid);
  const check = await f.http.inject({ method: "POST", url: url + "/verify", headers, payload: {} });
  assert.equal(check.json().evidence, "target_changed");
  assert.doesNotMatch(check.body, /never-return/);
  assert.equal(calls, 1);
});

test("BUG-026 an interrupted bulk cursor retains counts without marking an incomplete batch successful", async t => {
  const f = await fixture(t), cid = f.connection(), headers = f.headers(f.admin);
  let i = 0;
  f.app.connections.get = async () => ({
    db: () => ({ runCursorCommand: () => ({
      closed: false, close: async () => {},
      next: async () => ({ ok: 1, idx: i++ }),
    }) }),
    startSession: () => ({ inTransaction: () => false, endSession: async () => {} }),
  }) as unknown as MongoClient;
  const base = "/api/connections/" + cid, operation_id = randomUUID();
  const request = { database: "admin", command: { bulkWrite: 1, errorsOnly: false,
    nsInfo: [{ ns: "db.items" }], ops: Array.from({ length: 101 }, (_, n) => ({ insert: 0, document: { n } })) } };
  const rule = commandReview({ id: cid, name: "Test", updated_at: 1 }, request);
  const res = await f.http.inject({ method: "POST", url: base + "/execute", headers,
    payload: { ...request, operation_id, confirmation: responseFor(rule, rule.expected, true) } });
  assert.equal(res.json().outcome, "pending", res.body);
  const close = await f.http.inject({ method: "POST", url: base + "/contexts/" + res.json().context_id + "/action", headers, payload: { action: "close" } });
  assert.equal(close.statusCode, 200);
  const row = f.app.operations.get(f.admin.user.id, cid, operation_id);
  assert.equal(row.state, "unknown");
  assert.equal(row.counts?.reported, 100);
  assert.equal(row.needs_attention, true);
});

test("BUG-026 missing write count is never a confirmed success", async t => {
  const f = await fixture(t), cid = f.connection(), operation_id = randomUUID();
  f.app.connections.get = async () => ({ db: () => ({ command: async () => ({ ok: 1 }) }) }) as unknown as MongoClient;
  const request = { database: "db", command: { insert: "items", documents: [{ _id: 1 }] } };
  const rule = commandReview({ id: cid, name: "Test", updated_at: 1 }, request);
  const result = await f.http.inject({ method: "POST", url: "/api/connections/" + cid + "/execute", headers: f.headers(f.admin),
    payload: { ...request, operation_id, confirmation: responseFor(rule, rule.expected, true) } });
  assert.equal(result.json().outcome, "unknown");
  assert.equal(f.app.operations.get(f.admin.user.id, cid, operation_id).state, "unknown");
});
