import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resource } from "../scripts/desktop/resources.js";
import { inspectArchive, summarize } from "../scripts/verify/desktop-summary.js";

const run = { id: 123, sha: "a".repeat(40), url: "https://example.org/actions/runs/123", version: "0.1.0-rc.1" };
const artifacts = [
  "desktop-win32-x64", "desktop-linux-x64-deb", "desktop-linux-arm64-deb", "desktop-linux-x64-rpm",
  "desktop-linux-arm64-rpm", "desktop-darwin-x64", "desktop-darwin-arm64",
].map((name, index) => ({
  id: index + 1, name, expired: false, workflow_run: { id: run.id, head_sha: run.sha },
  size_in_bytes: 20, digest: "sha256:" + "b".repeat(64),
}));
const installer = { size: 3 * 1048576, sha256: "c".repeat(64) };

test("desktop summary combines six retained artifacts with a retry from the same run", async () => {
  const retry = { ...artifacts[1], id: 42 };
  const retained = artifacts.filter(artifact => artifact.id !== 2);
  const result = await summarize(run, [retry, ...retained, { ...retry, name: "other-job" }], async (item, spec) => {
    assert.equal(spec.artifact, item.name);
    return installer;
  });
  assert.ok(result.ok);
  assert.match(result.markdown, /7\/7/);
  assert.equal(result.markdown.match(/\]\(https:/g)?.length, 8);
  assert.ok(result.markdown.includes(run.url + "/artifacts/42)"));
  assert.ok(result.markdown.includes("DBForester-0.1.0-rc.1-windows-x64-Setup.exe"));
  assert.ok(result.markdown.includes("3.00 MiB"));
  assert.ok(result.markdown.includes(installer.sha256));
  assert.ok(!result.markdown.includes(artifacts[0].digest));
});

test("missing, expired, ambiguous, unrelated and unreadable artifacts fail without hiding other downloads", async () => {
  const result = await summarize(run, [
    artifacts[1], artifacts[1], { ...artifacts[2], expired: true },
    { ...artifacts[3], workflow_run: { id: 124, head_sha: run.sha } },
    { ...artifacts[4], workflow_run: { id: run.id, head_sha: "0".repeat(40) } },
    artifacts[5], artifacts[6],
  ], async item => {
    if (item.id === 6) throw new Error("private URL");
    return installer;
  });
  assert.equal(result.ok, false);
  assert.match(result.markdown, /1\/7/);
  for (const reason of ["缺少产物", "产物重复", "产物已过期", "运行或提交不符", "下载或读取验收记录失败"]) {
    assert.ok(result.markdown.includes(reason));
  }
  assert.ok(!result.markdown.includes("private URL"));
  assert.ok(result.markdown.includes(run.url + "/artifacts/7)"));
});

test("archive integrity is checked before reading any installer or acceptance report", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-integrity-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "invalid.zip");
  await fs.writeFile(file, Buffer.alloc(artifacts[0].size_in_bytes));
  await assert.rejects(inspectArchive(file, artifacts[0], resource("win32-x64"), run), /压缩包大小或摘要不符/);
});
