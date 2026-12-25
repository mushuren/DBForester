import assert from "node:assert/strict";
import test from "node:test";
import type { MongoClient } from "mongodb";
import { Engine } from "../src/core/engine.js";

test("failed first pages release both cursor and session without exhausting context capacity", async () => {
  for (const kind of ["cursor", "change_stream"] as const) {
    const engine = new Engine();
    let closed = 0, ended = 0;
    const failure = async () => { throw new Error("first page failed"); };
    const cursor = () => ({ next: failure, tryNext: failure, close: async () => { closed++; } });
    const client = {
      startSession: () => ({ inTransaction: () => false, endSession: async () => { ended++; } }),
      db: () => ({ runCursorCommand: cursor, collection: () => ({ watch: cursor }) }),
    } as unknown as MongoClient;
    try {
      for (let i = 0; i < 130; i++) {
        await assert.rejects(engine.create(client, "actor", "cid", "test", kind, "items"));
        assert.equal(closed, i + 1);
        assert.equal(ended, i + 1);
      }
      const session = await engine.create(client, "actor", "cid", "test", "session");
      assert.ok(session.context_id);
    } finally { await engine.close(); }
    assert.equal(ended, 131);
  }
});

test("status is actor/connection isolated, preserves origin across databases, and never renews idle expiry", async t => {
  let now = 1000000, ended = 0, aborted = 0;
  t.mock.method(Date, "now", () => now);
  const engine = new Engine();
  const client = {
    startSession: () => { let transaction = false; return {
      startTransaction: () => { transaction = true; }, inTransaction: () => transaction,
      abortTransaction: async () => { aborted++; transaction = false; }, endSession: async () => { ended++; },
    }; },
    db: () => ({ command: async () => ({ ok: 1 }) }),
  } as unknown as MongoClient;
  try {
    const result = await engine.create(client, "actor", "connection", "origin", "transaction");
    const id = String(result.context_id);
    assert.deepEqual(engine.status("other", "connection"), []);
    assert.deepEqual(engine.status("actor", "other"), []);
    now += 5000;
    await engine.execute(client, "actor", "connection", "second", { ping: 1 }, id);
    const expires = engine.status("actor", "connection")[0].expires_at;
    assert.equal(engine.status("actor", "connection")[0].origin_database, "origin");
    assert.equal(engine.status("actor", "connection")[0].database, "second");
    assert.equal(engine.activity().transactions, 1);
    now += 299999;
    assert.equal(engine.status("actor", "connection")[0].expires_at, expires);
    now += 2;
    assert.deepEqual(engine.status("actor", "connection"), []);
    await assert.rejects(engine.action("actor", "connection", id, "refresh"), {code:"CONTEXT_EXPIRED"});
    await engine.reap();assert.equal(ended,1);assert.equal(aborted,1);
    assert.equal(engine.activity().contexts,0);
  } finally { await engine.close(); }
});

test("BUG-001 terminal failures block queued writes and context actions even if the driver still reports an active session", async () => {
  for (const operation of ["commit", "abort"]) {
    const engine = new Engine();
    let calls = 0, attempts = 0;
    let fail!: (reason: Error) => void;
    const end = () => {
      attempts++;
      return new Promise<void>((_, reject) => { fail = reject; });
    };
    const client = {
      startSession: () => ({
        inTransaction: () => true, startTransaction() {}, endSession: async () => {},
        commitTransaction: end, abortTransaction: async () => { if (!attempts) await end(); },
      }),
      db: () => ({ command: async () => { calls++; return { ok: 1 }; } }),
    } as unknown as MongoClient;
    try {
      const { context_id: id } = await engine.create(client, "a", "c", "db", "transaction");
      const finishing = engine.action("a", "c", id, operation);
      await new Promise(resolve => setImmediate(resolve));
      const pending = engine.execute(client, "a", "c", "db", { insert: "items", documents: [{ _id: 781 }] }, id);
      const failure = assert.rejects(finishing, { outcome: "unknown" });
      const rejected = assert.rejects(pending, { code: "TRANSACTION_INACTIVE" });
      fail(new Error("lost acknowledgement"));
      await Promise.all([failure, rejected]);
      const [status] = engine.status("a", "c");
      assert.equal(status.transaction_state, "unknown");
      assert.equal(status.transaction_active, false);
      await assert.rejects(engine.execute(client, "a", "c", "db", { commitTransaction: 1 }, id), { code: "TRANSACTION_INACTIVE" });
      await assert.rejects(engine.action("a", "c", id, "refresh"), { code: "TRANSACTION_INACTIVE" });
      assert.equal(calls, 0);
      assert.equal(attempts, 1);
    } finally { await engine.close(); }
  }
});

test("BUG-001 an inactive driver transaction never falls through to ordinary writes", async () => {
  const engine = new Engine();
  let sent = false;
  const client = {
    startSession: () => ({ startTransaction() {}, inTransaction: () => false, endSession: async () => {} }),
    db: () => ({ command: async () => { sent = true; return { ok: 1 }; } }),
  } as unknown as MongoClient;
  try {
    const { context_id: id } = await engine.create(client, "a", "c", "db", "transaction");
    await assert.rejects(engine.execute(client, "a", "c", "db", { insert: "items", documents: [{}] }, id),
      { code: "TRANSACTION_INACTIVE" });
    assert.equal(sent, false);
    assert.equal(engine.status("a", "c")[0].transaction_state, "ended");
  } finally { await engine.close(); }
});
