import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { readAppInfo } from "../src/core/app-info.js";
import { formatAppInfo, versionLabel } from "../src/shared/app-info.js";
import { fixture } from "./harness.js";

async function project(t: TestContext) {
  const base = path.resolve("out/regression");
  await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, "app-info-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.2.3-rc.1", type: "module" }));
  return root;
}

test("app info requires login, works without connections and never mixes source and old builds", async t => {
  const root = await project(t);
  await fs.mkdir(path.join(root, "dist/server"), { recursive: true });
  await fs.writeFile(path.join(root, "dist/server/build-info.json"), JSON.stringify({
    version: "0.9.0", commit: "b".repeat(40), builtAt: "2025-01-01T00:00:00Z",
  }));
  const f = await fixture(t, { root });
  const url = "/api/app/info";
  assert.equal((await f.http.inject({ method: "GET", url })).statusCode, 401);
  await f.app.auth.add("app-member", "regression-password", false);
  const member = await f.app.auth.login("app-member", "regression-password");
  // A running service keeps its own version when the next deployment is staged.
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
  for (const session of [f.admin, member]) {
    const res = await f.http.inject({ method: "GET", url, headers: f.headers(session) });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(res.json(), {
      name: "DBForester", description: "面向 MongoDB 的数据库运维工具", version: "1.2.3-rc.1",
      platform: process.platform, arch: process.arch, build: { builtAt: null, commit: null },
    });
  }
});

test("a Web build without Git records the manifest version and time, with no working tree data", async t => {
  const root = await project(t);
  const script = path.join(root, "scripts/build-info.ts");
  await fs.mkdir(path.dirname(script));
  await fs.copyFile("scripts/build-info.ts", script);
  execFileSync(process.execPath, [script, "server"], { cwd: root, env: { ...process.env, PATH: "" }, windowsHide: true });
  const file = path.join(root, "dist/server/build-info.json");
  const record = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual(record, { version: "1.2.3-rc.1", builtAt: record.builtAt, commit: null });
  assert(Number.isFinite(Date.parse(record.builtAt)));
  const info = await readAppInfo(file);
  assert.equal(info.version, record.version);
  assert.deepEqual(info.build, { builtAt: record.builtAt, commit: null });
  const text = formatAppInfo(info, "服务端系统");
  assert(text.includes("版本：1.2.3-rc.1\n预发布版本"));
  assert(text.includes(`服务端系统：${process.platform} ${process.arch}`));
  assert(text.includes("提交：未提供"));
});

test("desktop keeps the installed version and only copies public build fields", async t => {
  const root = await project(t);
  const file = path.join(root, "build-info.json");
  const installed = { name: "DBForester", version: "0.0.0" };
  const empty = { builtAt: null, commit: null };
  assert.deepEqual((await readAppInfo(file, installed)).build, empty);
  await fs.writeFile(file, "bad json");
  assert.deepEqual((await readAppInfo(file, installed)).build, empty);
  await fs.writeFile(file, JSON.stringify({ builtAt: "not a date", commit: "secret/path", version: "secret/path" }));
  assert.deepEqual((await readAppInfo(file)).build, empty);
  assert.equal((await readAppInfo(file)).version, "未提供");
  const build = { builtAt: "2026-12-10T00:00:00.000Z", commit: "a".repeat(40) };
  await fs.writeFile(file, JSON.stringify({ ...build, version: "1.2.3", dirty: true, secret: "not copied" }));
  const info = await readAppInfo(file, installed);
  assert.deepEqual(info.build, build);
  assert.equal(info.version, "0.0.0");
  const text = formatAppInfo(info, "系统");
  assert(text.includes("尚未正式发布"));
  assert(text.includes("构建时间：2026-12-10T00:00:00.000Z"));
  assert(text.includes("提交：" + build.commit));
  assert.doesNotMatch(text, /工作区|Electron|发布时间|not copied/);
  assert.equal(versionLabel("1.2.3"), undefined);
  assert.equal(versionLabel("1.2.3+build-1"), undefined);
});
