import test from "node:test";
import assert from "node:assert/strict";
import type { MongoClient } from "mongodb";
import { Engine } from "../src/core/engine.js";

test("BUG-017 initial cursor failure discards only undelivered results in an existing session", async () => {
  const engine = new Engine();
  let opens = 0, closes = 0, ends = 0;
  const client = {
    startSession: () => ({ inTransaction: () => false, endSession: async () => { ends++; } }),
    db: () => ({ runCursorCommand() {
      const attempt = ++opens;
      let n = 0;
      return {
        closed: false, close: async () => { closes++; },
        async next() {
          n++;
          if (attempt === 1 && n === 2) throw Error("first batch failed");
          if (attempt === 2 && n === 101) throw Error("subsequent page failed");
          if (n > 101) return null;
          return { source: String(attempt) };
        },
      };
    } }),
  } as unknown as MongoClient;
  try {
    const {context_id: id} = await engine.create(client, "a", "c", "db", "session");
    const run = () => engine.execute(client, "a", "c", "db", {find:"items"}, id);
    await assert.rejects(run());
    assert.equal(engine.status("a","c")[0].cursor_open, false);
    assert.equal(closes, 1);
    assert.equal(ends, 0);
    const valid = await run();
    assert.equal(valid.result.documents.length, 100);
    assert(valid.result.documents.every((row:{source:string}) => row.source === "2"));
    await assert.rejects(engine.action("a","c",id,"next"));
    assert.equal(engine.status("a","c")[0].cursor_open, true);
    await assert.rejects(run(), {code:"CONTEXT_BUSY"});
    await engine.action("a","c",id,"close_cursor");
    assert.equal(closes, 2);
  } finally { await engine.close(); }
  assert.equal(ends,1);
});

test("BUG-023 continuation reports the current cursor's source even when a session is reused", async () => {
  const engine = new Engine();
  const client = {
    startSession: () => ({ endSession: async () => {} }),
    db: () => ({ runCursorCommand() {
      let remaining = 101;
      return { closed: false, close: async () => {}, next: async () => remaining-- > 0 ? { ok: 1 } : null };
    } }),
  } as unknown as MongoClient;
  try {
    const { context_id: id } = await engine.create(client, "a", "c", "db", "session");
    for (const [command, read] of [
      [{ find: "books" }, true],
      [{ bulkWrite: 1, ops: [], nsInfo: [] }, false],
      [{ aggregate: "books", pipeline: [{ $out: "other" }] }, false],
      [{ aggregate: "books", pipeline: [] }, true],
    ] as const) {
      await engine.execute(client, "a", "c", "db", command, id);
      const page = await engine.action("a", "c", id, "next");
      assert.equal(page.result.has_more, false);
      assert.equal(page.cursor_read_only, read);
    }
  } finally { await engine.close(); }
});
