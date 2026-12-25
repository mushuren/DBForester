import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { downloadFile, retryDownload } from "../scripts/desktop/download.js";
import { pullImage } from "../scripts/verify/pull-image.js";

test("downloads recover from throttling and an interrupted transfer without appending to partial files", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dbforester-download-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    if (calls === 1) res.writeHead(429).end();
    else if (calls === 2) {
      res.writeHead(200, { "Content-Length": 1024 });
      res.write("truncated", () => res.destroy());
    } else if (calls === 3) res.end("ok");
    else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const file = path.join(directory, "partial");
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  await downloadFile(url, file, wait);
  assert.equal(await fs.readFile(file, "utf8"), "ok");
  await assert.rejects(downloadFile(url, file, wait), /404/);
  assert.deepEqual(waits, [10_000, 30_000]);
  assert.equal(calls, 4);
});

test("only transient errors retry, at most four attempts", async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  let calls = 0;
  await assert.rejects(retryDownload(async () => {
    calls++;
    throw Object.assign(new Error("unavailable"), { status: 503 });
  }, wait), /unavailable/);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [10_000, 30_000, 60_000]);
  for (const error of [
    new Error("SHA-256 mismatch"),
    Object.assign(new Error("disk full"), { code: "ENOSPC" }),
    Object.assign(new Error("docker"), { stderr: "manifest unknown" }),
  ]) {
    await assert.rejects(retryDownload(async () => { throw error; }, wait), error);
  }
  assert.equal(waits.length, 3);
});

test("Docker retries the primary source before using the designated mirror", async () => {
  const pulls: string[] = [];
  const pull = async (image: string) => {
    pulls.push(image);
    if (pulls.length < 3) throw Object.assign(new Error("docker"), { stderr: "toomanyrequests: Rate exceeded" });
  };
  assert.equal(await pullImage("primary", "mirror", pull, async () => {}), "mirror");
  assert.deepEqual(pulls, ["primary", "primary", "mirror"]);
});
