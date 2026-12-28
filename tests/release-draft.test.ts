import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { archive, draftContent, sumsName, tagMessage, uploadDraft } from "../scripts/release/assets.js";
import { GitHub } from "../scripts/release/github.js";
import { prepare } from "../scripts/release/prepare.js";
import { createDraft, releaseCommit, verifyMerge } from "../scripts/release/release.js";
import { releaseVersion } from "../scripts/release/version.js";
import { desktopArchives } from "./helpers/desktop-archives.js";
import { fixture, workflow } from "./helpers/release.js";

const release = releaseVersion("0.1.0-rc.1");

test("Windows verifies all seven ZIPs using only system tools", { skip: process.platform !== "win32" }, async t => {
  const { dir } = fixture(t);
  const original = process.env.PATH!;
  try {
    process.env.PATH = path.join(process.env.SystemRoot!, "System32");
    const { api } = desktopArchives(dir, release, "abc", "def");
    const { files } = await archive(api, { sha: "abc", id: 42, version: release.version, url: "" }, dir);
    assert.equal(files.length, 8);
    assert.equal(files.at(-1)?.name, sumsName);
  } finally {
    process.env.PATH = original;
  }
});

test("only the same repository's merged preparation PR and successful push CI at this SHA permit packaging", async t => {
  const { dir } = fixture(t);
  const { api, ci, pull } = desktopArchives(dir, release, "abc", "def");
  const check = () => verifyMerge(api, release, "abc", "def", async () => { ci.status = "completed"; });
  ci.status = "in_progress";
  await check();
  ci.conclusion = "failure";
  await assert.rejects(check(), /CI 未通过/);
  ci.head_sha = "other";
  await assert.rejects(check(), /提交不符/);
  pull.head.ref = "fix/ordinary";
  await assert.rejects(check(), /准备 PR/);
  pull.head.ref = release.prepare;
  pull.head.repo.full_name = "other/repo";
  await assert.rejects(check(), /准备 PR/);
});

test("real archives yield seven versioned installers and an annotated tag bound to the exact manifest", async t => {
  const { dir, repo, api, main, mergePreparation } = fixture(t);
  await prepare(repo, api, release.version, main);
  const sha = mergePreparation(release.version);
  const ref = "refs/heads/" + release.branch;
  const { source } = releaseCommit(repo, ref, sha, main);
  assert.throws(() => releaseCommit(repo, ref, sha, source), /合并提交/);
  const mock = desktopArchives(dir, release, sha, source);
  await verifyMerge(mock.api, release, sha, source);
  const missing = mock.artifacts.pop()!;
  await assert.rejects(createDraft(repo, mock.api, release, sha, 42), /缺少产物/);
  assert.deepEqual(repo.tags(), []);
  mock.artifacts.push(missing);
  const link = await createDraft(repo, mock.api, release, sha, 42);
  assert.equal(link, "https://example.org/draft");
  assert.equal(repo.tagCommit(release.tag), sha);
  assert.equal(mock.records[0].prerelease, true);
  assert.equal(mock.records[0].draft, true);
  assert.equal(mock.records[0].name, "DBForester v0.1.0-rc.1");
  assert.equal(mock.records[0].tag_name, release.tag);
  assert.match(mock.records[0].body, /支持批量管理/);
  assert.ok(mock.records[0].body.includes(`[发布流程](https://github.com/owner/repo/blob/${sha}/docs/RELEASE.md)`));
  assert.ok(mock.records[0].body.includes(`[文档](https://github.com/owner/repo/tree/${sha}/docs)`));
  assert.ok(repo.file(sha, release.notes).includes("[发布流程](../RELEASE.md)和[文档](..)"));
  assert.ok(mock.records[0].body.includes(sha));
  assert.ok(!mock.records[0].body.startsWith("# DBForester"));
  const prefix = "DBForester-0.1.0-rc.1-";
  const expected = ["windows-x64-Setup.exe", "mac-x64.dmg", "mac-arm64.dmg", "linux-x64.deb",
    "linux-arm64.deb", "linux-x64.rpm", "linux-arm64.rpm"].map(suffix => prefix + suffix).sort();
  assert.deepEqual([...mock.data.keys()].sort(), [...expected, sumsName]);
  const hash = (name: string) => createHash("sha256").update(mock.data.get(name)!).digest("hex");
  assert.equal(mock.data.get(sumsName)!.toString(), expected.map(name => hash(name) + "  " + name + "\n").join(""));
  assert.equal(repo.git("tag", "-l", release.tag, "--format=%(contents)").trimEnd(), tagMessage(release, hash(sumsName)));
  assert.equal(releaseCommit(repo, ref, sha, main).release.tag, release.tag);
  repo.git("commit", "--allow-empty", "-m", "later fix");
  repo.git("push", "origin", "HEAD:" + ref);
  assert.throws(() => releaseCommit(repo, ref, sha, main), /分支已变化/);
  assert.equal(repo.tagCommit(release.tag), sha);
});

test("a partially uploaded draft is resumed without replacement and published or divergent records are protected", async t => {
  const { dir } = fixture(t);
  const stable = releaseVersion("1.0.0");
  const { api, assets, records } = desktopArchives(dir, stable, "a", "b");
  const { files } = await archive(api, { sha: "a", id: 42, version: stable.version, url: "" }, dir);
  const content = draftContent(stable, "a", "说明", files);
  assert.equal(content.prerelease, false);
  const fail = new GitHub(api.repository, "fixture", (url, init) => {
    if (init?.body instanceof Blob && assets.length === 3) return Promise.resolve(new Response("failed", { status: 502 }));
    return api.request(url, init);
  });
  await assert.rejects(uploadDraft(fail, content, files, dir), /HTTP 502/);
  const resume = () => uploadDraft(api, content, files, dir);
  assert.equal(assets.length, 3);
  assets.push({ id: 99, state: "starter", size: 0, digest: "", name: files[3].name });
  await resume();
  await resume();
  assert.equal(assets.length, 8);
  assert.equal(records.length, 1);
  assets[0].digest = "sha256:bad";
  await assert.rejects(resume(), /摘要不符/);
  records[0].draft = false;
  await assert.rejects(resume(), /禁止覆盖/);
});

test("the release workflow is gated on the matching CI and reuses the read-only desktop workflow", () => {
  const wf = workflow("release");
  assert.deepEqual(wf.on, { push: { branches: ["release/*"], paths: ["docs/release-notes/v*.md"] } });
  assert.equal(wf.concurrency["cancel-in-progress"], false);
  assert.deepEqual(wf.jobs.packages.permissions, { contents: "read", actions: "read" });
  assert.equal(wf.jobs.packages.uses, "./.github/workflows/desktop.yml");
  assert.equal(wf.jobs.packages.needs, "verify");
  assert.equal(wf.jobs.draft.needs, "packages");
  assert.deepEqual(wf.jobs.draft.permissions, { contents: "write", actions: "read" });
});
