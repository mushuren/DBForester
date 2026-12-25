import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { responseFor, toolReview } from "../src/shared/confirmation.js";
import type { ToolSpec } from "../src/shared/contracts.js";
import { deferred, fixture } from "./harness.js";

// A child can exit before the last pipe data reaches the parent. Drive the
// events separately so the regression does not depend on OS scheduling.
class Worker extends EventEmitter {
  readonly pid = 12345;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly started = deferred();
  connected = true;

  constructor(readonly fault?: Fault) {
    super();
  }

  send(_message: unknown, callback: (error: Error | null) => void) {
    this.started.resolve();
    if (this.fault === "send") throw new Error("private-error");
    if (this.fault === "callback") setImmediate(() => callback(new Error("private-error")));
    return true;
  }

  disconnect() {
    this.connected = false;
    this.emit("disconnect");
  }

  async close(code: number | null = 0) {
    this.connected = false;
    this.stdout.end();
    this.stderr.end();
    await tick();
    this.emit("close", code);
  }
}

const read: ToolSpec = { tool: "mongofiles", database: "demo", options: { action: "list" } };

const write: ToolSpec = { ...read, options: { action: "delete", filename: "demo.txt" } };
type Fault = "create" | "open" | "write" | "close" | "register" | "fork" | "spawn" | "send" | "callback" | "worker";

async function start(t: TestContext, spec = read, fault?: Fault) {
  const worker = new Worker(fault);
  const { app, admin, connection, dataDir } = await fixture(t);
  const cid = connection();
  const { tools, store, files } = app;
  tools.start();
  Object.assign(tools, { detect: async () => ({ available: true, executable: "unused" }) });
  t.mock.method(app.connections, "resolve", () => ({
    uri: "mongodb://sample:fake-password@127.0.0.1:1",
  }));

  const launch = childProcess.fork;
  let missingClose = false;
  const fork = t.mock.method(childProcess, "fork", () => {
    if (fault === "fork") throw new Error("private-error");
    if (fault === "spawn") {
      const failed = launch("unused", [], {
        execPath: path.join(dataDir, "missing-worker.exe"), silent: true, windowsHide: true,
      });
      // A premature IPC disconnect on Windows can suppress close. Release
      // the task on regression so fixture teardown can report the failure.
      const timer = setTimeout(() => {
        missingClose = true;
        failed.emit("close", 1, null);
      }, 5000);
      failed.once("close", () => clearTimeout(timer));
      return failed;
    }
    return worker;
  });
  if (fault === "register") t.mock.method(files, "register", async () => { throw new Error("private-error"); });
  const create = fs.createWriteStream;
  const errors: string[] = [];
  let ends = 0;
  const open = t.mock.method(fs, "createWriteStream", (...args: Parameters<typeof create>) => {
    if (path.basename(String(args[0])) !== "execution.log") return create(...args);
    if (fault === "create") throw new Error("private-error");
    if (fault === "open") return create(path.join(dataDir, "absent", "execution.log"));
    if (fault === "write" || fault === "close") {
      return new Writable({
        write(_chunk, _encoding, done) { done(fault === "write" ? new Error("private-error") : null); },
        destroy(error, done) { done(fault === "close" ? new Error("private-error") : error); },
      });
    }
    const stream = create(...args);
    stream.on("error", (error: NodeJS.ErrnoException) => errors.push(error.code ?? "error"));
    const end = stream.end.bind(stream);
    t.mock.method(stream, "end", (...args: Parameters<typeof end>) => {
      ends++;
      return end(...args);
    });
    return stream;
  });
  syncBuiltinESMExports();
  t.after(() => {
    fork.mock.restore();
    open.mock.restore();
    syncBuiltinESMExports();
  });

  const review = toolReview(store.access(admin.user, cid).connection, spec);
  const job = await tools.submit(admin.user.id, cid, {
    ...spec, confirmation: responseFor(review, review.expected),
  });
  const active = tools["active"].get(job.id)!;
  await Promise.race([worker.started.promise, active.promise]);
  async function interrupt(reason: string) {
    const disconnected = once(worker, "disconnect", { signal: AbortSignal.timeout(10000) });
    if (reason === "cancel") tools.cancel(cid, job.id);
    if (reason === "timeout") active.task.deadline = 1;
    if (reason === "revoke") store.run("UPDATE members SET disabled=1 WHERE id=?", admin.user.id);
    try {
      await disconnected;
    } catch (error) {
      await worker.close(1);
      await active.promise;
      throw error;
    }
  }
  async function result() {
    await active.promise;
    const task = store.task(cid, job.id);
    assert.equal(fork.mock.callCount(), 1);
    assert.equal(missingClose, false, "worker did not close after failed spawn");
    assert.equal(task.process_id ?? null, null);
    assert.equal(active.worker, undefined);
    assert.equal(tools["active"].has(job.id), false);
    assert.equal(fs.existsSync(path.join(dataDir, "work", job.id)), false);
    const log = task.artifacts.find((item: { name: string }) => item.name === "execution.log");
    const output = log && await fs.promises.readFile((await files.resolve(cid, log.id)).path, "utf8");
    return { task, output, ends, errors };
  }
  return { worker, interrupt, result };
}

for (const side of ["stdout", "stderr"] as const) {
  for (const late of [false, true]) {
    test(`keeps ${side} delivered ${late ? "after" : "before"} exit until close`, async t => {
      const { worker, result } = await start(t);
      const line = "最后一行\n";
      if (!late) worker[side].write(line);
      worker.emit("exit", 0);
      await Promise.resolve();
      if (late) worker[side].write(line);
      await worker.close();
      const { task, output, ends, errors } = await result();
      assert.deepEqual(errors, []);
      assert.equal(output, line);
      assert.equal(task.log, line);
      assert.equal(task.state, "succeeded");
      assert.equal(ends, 1);
    });
  }
}

test("keeps split UTF-8, interleaved lines and both unterminated tails intact", async t => {
  const { worker, result } = await start(t);
  const utf8 = Buffer.from("完成");
  worker.stdout.write(utf8.subarray(0, 2));
  worker.stderr.write("警告\n最后");
  worker.emit("exit", 0);
  await tick();
  worker.stdout.write(utf8.subarray(2));
  worker.stdout.write("\n输出尾部");
  worker.stderr.write("一条");
  await worker.close();
  worker.emit("close", 0);
  const { task, output, ends } = await result();
  assert.equal(task.state, "succeeded");
  assert.equal(output, "警告\n完成\n输出尾部\n最后一条");
  assert.equal(task.log, output);
  assert.equal(ends, 1);
});

test("redacts secrets split across chunks before persisting either log", async t => {
  const { worker, result } = await start(t);
  worker.stdout.write("uri mongodb://sample:fake-");
  worker.stderr.write("password fake-");
  worker.stdout.write("password@127.0.0.1:1\n");
  worker.emit("exit", 0);
  worker.stderr.write("password");
  await worker.close();
  const { task, output } = await result();
  assert.equal(output, "uri [连接已隐藏]\npassword ***");
  assert.equal(task.log, output);
});

test("keeps private filter output out of both logs even on a late failure", async t => {
  const { worker, result } = await start(t, {
    tool: "mongoexport", database: "demo", collection: "docs", options: { query: { field: "private-value" } },
  });
  worker.stdout.write("private-value\n");
  worker.emit("exit", 1);
  worker.stderr.write("private-value");
  await worker.close(1);
  const { task, output } = await result();
  assert.equal(task.state, "failed");
  assert.doesNotMatch(JSON.stringify(task), /private-value/);
  assert.match(output, /筛选条件已保护/);
  assert.equal(output, task.log);
});

test("limits file and UTF-8 tail sizes and skips the rest of an oversized line", async t => {
  const { worker, result } = await start(t);
  const block = "x".repeat(65535) + "\n";
  for (let i = 0; i < 129; i++) worker.stdout.write(block);
  worker.stderr.write("尾".repeat(50000) + "\n");
  worker.stdout.write("x".repeat(128 * 1024 + 1));
  worker.stdout.write("discard-this-suffix\n");
  worker.emit("exit", 0);
  await worker.close();
  const { task, output } = await result();
  assert.equal(Buffer.byteLength(output), 8 * 1024 * 1024);
  assert.ok(Buffer.byteLength(task.log) <= 128 * 1024);
  assert.match(task.log, /^尾+\n\[过长日志行已省略\]\n$/);
});

for (const fault of ["create", "open", "write", "close", "register"] as const) {
  test(`log ${fault} failure does not change a successful write or expose raw errors`, async t => {
    const { worker, result } = await start(t, write, fault);
    worker.stdout.write("before\n");
    await tick();
    worker.emit("exit", 0);
    worker.stderr.write("after\n");
    await worker.close();
    const { task, output } = await result();
    assert.equal(task.state, "succeeded");
    assert.equal(output, undefined);
    assert.match(task.log, /before\nafter\n/);
    assert.match(task.log, /日志未能完整保存/);
    assert.doesNotMatch(JSON.stringify(task), /private-error/);
  });
}

for (const fault of ["fork", "spawn"] as const) {
  test(`a ${fault} failure never starts the write`, async t => {
    const { result } = await start(t, write, fault);
    const { task } = await result();
    assert.equal(task.state, "failed");
    assert.ok(!task.execution_started);
  });
}

test("the real worker reports a missing tool only once on error followed by close", async () => {
  const worker = childProcess.fork(new URL("../src/core/tool-worker.ts", import.meta.url), [], {
    execArgv: ["--import", "tsx"], silent: true, windowsHide: true, timeout: 15000,
  });
  const messages: unknown[] = [];
  worker.on("message", message => messages.push(message));
  const closed = once(worker, "close");
  worker.send({
    executable: path.resolve("out/regression", crypto.randomUUID(), "missing-tool.exe"),
    args: [], cwd: process.cwd(),
  });
  assert.equal((await closed)[0], 1);
  assert.deepEqual(messages, [{ code: 1, signal: null }]);
});

test("a signal during a write preserves the unknown outcome and final diagnostics", async t => {
  const { worker, result } = await start(t, write);
  worker.emit("exit", null, "SIGTERM");
  worker.stderr.write("interrupted");
  await worker.close(null);
  const { task, output } = await result();
  assert.equal(task.state, "unknown");
  assert.equal(output, "interrupted");
});

for (const fault of ["send", "callback", "worker"] as const) {
  test(`worker ${fault} error drains pipes and never repeats an uncertain write`, async t => {
    const { worker, result } = await start(t, write, fault);
    if (fault === "worker") worker.emit("error", new Error("private-error"));
    await tick();
    const disconnected = !worker.connected;
    worker.stderr.write("last diagnostic");
    await worker.close(1);
    const { task, output, ends } = await result();
    assert.ok(disconnected);
    assert.equal(task.state, "unknown");
    assert.equal(output, "last diagnostic");
    assert.equal(ends, 1);
    assert.doesNotMatch(JSON.stringify(task), /private-error/);
  });
}

for (const spec of [read, write]) {
  test(`nonzero tool exit after ${spec.options?.action} preserves outcome and diagnostics`, async t => {
    const { worker, result } = await start(t, spec);
    worker.emit("exit", 2);
    await tick();
    worker.stderr.write("failed");
    await worker.close(2);
    const { task, output } = await result();
    assert.equal(task.state, spec === write ? "unknown" : "failed");
    assert.equal(output, "failed");
  });
}

test("parent disconnect waits for exit and both pipes even if IPC suppresses worker close", async t => {
  const { worker, interrupt, result } = await start(t);
  await interrupt("revoke");
  worker.emit("exit", 1);
  await tick();
  worker.stdout.end("before\n");
  await tick();
  worker.stderr.end("last");
  let neededFallback = false;
  const timer = setTimeout(() => {
    neededFallback = true;
    worker.emit("close", 1);
  }, 10000);
  try {
    const { task, output, ends } = await result();
    assert.equal(neededFallback, false, "task still waiting after both output pipes closed");
    assert.equal(task.state, "failed");
    assert.equal(output, "before\nlast");
    assert.equal(ends, 1);
  } finally {
    clearTimeout(timer);
  }
});

for (const [reason, state] of [["cancel", "cancelled"], ["timeout", "timed_out"], ["revoke", "failed"]]) {
  test(`${reason} stops the worker and still collects late output`, async t => {
    const { worker, interrupt, result } = await start(t);
    await interrupt(reason);
    worker.emit("exit", 1);
    await tick();
    worker.stderr.write("stopped");
    await worker.close(1);
    const { task, output, ends } = await result();
    assert.equal(task.state, state);
    assert.equal(output, "stopped");
    assert.equal(ends, 1);
  });
}
