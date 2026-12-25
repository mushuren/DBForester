import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, postOperation } from "../../src/web/shared/api/api";

test("BUG-026 a malformed response, dropped reply or failed acknowledgement never retries a write", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let mode = "offline", writes = 0, receipts = 0;
  const keys = new Set<string>();
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/received")) { receipts++; throw Error("disconnected"); }
    const { operation_id } = JSON.parse(String(init?.body));
    assert.match(operation_id, /^[0-9a-f-]{36}$/);
    keys.add(operation_id);
    writes++;
    if (mode === "offline") throw Error("lost response");
    if (mode === "html") return new Response("<html>gateway</html>");
    if (mode === "gateway") return new Response("<html>timeout</html>",{status:408});
    if (mode === "unrelated") return Response.json({ operation_id: "wrong", result: { ok: 1 } });
    if (mode === "empty") return Response.json({ operation_id });
    return Response.json({ operation_id, result: { ok: 1, n: 1 } });
  };
  const submit = () => postOperation<{result:{n:number}}>("/connections/c/execute",
    { database: "test", command: { insert: "demo", documents: [{ synthetic: true }] } });
  for (mode of ["offline", "html", "unrelated", "empty", "gateway"]) {
    await assert.rejects(submit, e => e instanceof ApiError &&
      (e.details as {outcome: string}).outcome === "unknown");
  }
  assert.equal(writes, 5);
  assert.equal(receipts, 0);
  mode = "accepted";
  assert.equal((await submit()).result.n, 1);
  assert.equal(keys.size, 6);
  assert.equal(writes, 6);
  assert.equal(receipts, 1);
});

test("BUG-027 HTTP 202 keeps the original operation pending without acknowledgement or replay", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls: string[] = [];
  let id = "";
  globalThis.fetch = async (input, init) => {
    calls.push(String(input));
    id = JSON.parse(String(init?.body)).operation_id;
    return Response.json({ operation_id: id, outcome: "pending", background: true }, { status: 202 });
  };
  const response = await postOperation("/connections/c/execute", {
    database: "admin", command: { shardCollection: "db.demo", key: { field: 1 } },
  });
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(response, { operation_id: id, outcome: "pending", background: true });
  assert.deepEqual(calls, ["/api/connections/c/execute"]);
});
