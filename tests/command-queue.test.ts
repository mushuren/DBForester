import test from "node:test";
import assert from "node:assert/strict";
import { CommandQueue } from "../src/core/command-queue.js";
import { commandClass } from "../src/shared/command-timeouts.js";
import { deferred } from "./harness.js";

test("BUG-027 limits active and waiting work by connection, count and bytes", async () => {
  const q = new CommandQueue({ perConnection: 1, global: 2, waitingPerConnection: 1, waiting: 2, waitingBytes: 32 });
  const hold = deferred(), events: string[] = [];
  const start = (cid: string, bytes = 0, signal?: AbortSignal) => q.run(cid, async () => {
    events.push(cid); await hold.promise; return cid;
  }, bytes, signal);
  const one = start("a"), two = start("a", 20), other = start("b");
  await assert.rejects(start("a"), { code: "QUEUE_FULL" });
  await assert.rejects(start("b", 13), { code: "QUEUE_FULL" });
  const cancel = new AbortController(), waiting = start("c", 11, cancel.signal);
  await assert.rejects(start("d"), { code: "QUEUE_FULL" });
  assert.deepEqual(events, ["a", "b"]);
  assert.throws(() => q.assertIdle("c"), { code: "OPERATIONS_ACTIVE" });
  cancel.abort();
  await assert.rejects(waiting, { code: "QUEUE_CANCELLED" });
  assert.deepEqual(q.activity, { executing: 2, queued: 1, background: 0 });
  hold.resolve();
  assert.deepEqual(await Promise.all([one, two, other]), ["a","a","b"]);
  assert.deepEqual(events, ["a", "b", "a"]);
  q.assertIdle();
});

test("BUG-027 foreground deadline does not free a slot or replay a write, shutdown drains the original", async () => {
  const q = new CommandQueue({ perConnection: 1, waitMS: 20 });
  const hold = deferred();
  let writes = 0;
  const work = q.run("a", async () => { writes++; await hold.promise; return "done"; });
  const waiting = q.run("a", async () => { writes++; });
  assert.equal(await q.respond(work, () => "pending", 1), "pending");
  assert.equal(q.activity.background, 1);
  await assert.rejects(waiting, { code:"QUEUE_TIMEOUT" });
  const pending = q.run("a", async () => { writes++; });
  const closed = q.drain();
  await assert.rejects(pending, { code:"SHUTTING_DOWN" });
  await assert.rejects(q.run("a", async () => {}), { code:"SHUTTING_DOWN" });
  assert.equal(writes, 1);
  hold.resolve();
  assert.equal(await work, "done");
  await closed;
  assert.deepEqual(q.activity, { executing: 0, queued: 0, background: 0 });
});

test("BUG-027 a timed-out session keeps its slot until the late cursor is closed", async () => {
  const q = new CommandQueue({ perConnection: 1 });
  const late = deferred();
  const job = q.run("a", async () => {
    q.hold("a", late.promise);
    throw new Error("timeout");
  });
  await assert.rejects(job, /timeout/);
  assert.throws(() => q.assertIdle("a"), { code: "OPERATIONS_ACTIVE" });
  const waiting = q.run("a", async () => "next");
  assert.equal(q.activity.queued, 1);
  late.resolve();
  assert.equal(await waiting, "next");
  q.assertIdle();
});

test("BUG-027 structural operations use their own budget; ordinary writes and reads remain separate", () => {
  for (const name of ["shardCollection", "dropDatabase", "renameCollection", "createIndexes", "reshardCollection"])
    assert.equal(commandClass(name, false), "structure");
  for (const name of ["insert", "update", "delete", "bulkWrite", "aggregate"]) assert.equal(commandClass(name, false), "write");
  assert.equal(commandClass("aggregate", false, [{ $out: "copy" }]), "structure");
  assert.equal(commandClass("aggregate", false, [{ $merge: "copy" }]), "write");
  for (const name of ["aggregate", "find", "listShards"]) assert.equal(commandClass(name, true), "query");
});
