import assert from "node:assert/strict";
import test from "node:test";
import { GitHub } from "../scripts/release/github.js";
import { checkPull, prepare } from "../scripts/release/prepare.js";
import { checkNotes, checkOrder, projectVersion, releaseVersion } from "../scripts/release/version.js";
import { fixture, workflow } from "./helpers/release.js";

test("release versions reject placeholders, invalid names, regressions and skipped sequence numbers", () => {
  for (const version of ["", "0.0.0", "0.0.0-alpha.1", "v1.1.0", "1.2", "1.1.0-rc", "01.2.3", "0.1.0-beta.0",
    "0.1.0-beta.01", "1.0.0+meta", "1.0.0-ALPHA.1", "1.2.3\n", "1.2.3/../../x", "1.0.0-rc.9007199254740992"]) {
    assert.throws(() => releaseVersion(version), version);
  }
  const history = ["v0.1.0-alpha.1", "v0.1.0-alpha.2", "v0.1.0-rc.1", "v0.1.0-rc.2", "v0.1.0"];
  for (let i = 0; i < history.length; i++) {
    const version = releaseVersion(history[i].slice(1));
    assert.equal(version.branch, "release/0.1.0");
    checkOrder(version, history.slice(0, i));
    assert.throws(() => checkOrder(version, history.slice(0, i + 1)));
  }
  checkOrder(releaseVersion("0.1.0"), []);
  checkOrder(releaseVersion("0.1.0-beta.2"), ["v0.1.0-beta.1"]);
  checkOrder(releaseVersion("0.1.0"), ["v0.1.0-beta.1"]);
  checkOrder(releaseVersion("0.1.1"), history);
  assert.throws(() => checkOrder(releaseVersion("0.1.2"), history));
  assert.throws(() => checkOrder(releaseVersion("0.1.0-rc.3"), history));
  assert.throws(() => checkOrder(releaseVersion("0.1.0-beta.1"), history.slice(0, 3)));
  assert.throws(() => checkOrder(releaseVersion("0.1.0-rc.3"), history.slice(0, 3)));
});

test("note and manifest validation rejects empty sections, titles, placeholders and divergent lock fields", () => {
  const release = releaseVersion("0.1.0");
  for (const text of ["", "# Wrong\n## 功能\n内容", "# DBForester v0.1.0\n\n## 功能\n\n## 修复\n- 说明",
    "# DBForester v0.1.0\n\n## 功能\n- <待填写>", "# DBForester v0.1.0\n## 功能\n- TODO"]) {
    assert.throws(() => checkNotes(text, release));
  }
  assert.throws(() => projectVersion('{"version":"1.0.0"}', '{"version":"1.0.0","packages":{"":{"version":"0.0.0"}}}'));
});

test("prepare resumes after an interrupted PR request and preserves the maintainer's edits", async t => {
  const { repo, main, pulls, api, write, commit } = fixture(t);
  const release = releaseVersion("0.1.0-rc.1");
  const outage = new GitHub("owner/repo", "fixture", async () => new Response("Denied", { status: 403 }));
  await assert.rejects(prepare(repo, outage, release.version, main), /HTTP 403/);
  assert.equal(repo.remote("refs/heads/" + release.branch), main);
  const sha = repo.remote("refs/heads/" + release.prepare)!;
  assert.equal(repo.version(sha), release.version);
  assert.equal(repo.sha("HEAD"), main);
  assert.throws(() => checkPull(repo, release.branch, release.prepare, main, sha), /占位符/);
  const url = await prepare(repo, api, release.version, main);
  assert.equal(pulls[0].base, release.branch);
  assert.equal(pulls[0].head, release.prepare);
  assert.ok(pulls[0].body.includes(release.notes));
  repo.git("switch", "--detach", sha);
  write(release.notes, "# DBForester v0.1.0-rc.1\n\n\n\n## 功能改进\n\n- 工具执行日志完整保留。\n");
  const edited = commit("notes");
  repo.git("push", "origin", "HEAD:refs/heads/" + release.prepare);
  assert.equal(await prepare(repo, api, release.version, main), url);
  assert.equal(pulls.length, 1);
  assert.equal(repo.remote("refs/heads/" + release.prepare), edited);
  checkPull(repo, release.branch, release.prepare, main, edited);
  assert.throws(() => checkPull(repo, "release/0.2.0", release.prepare, main, edited), /目标分支/);
  assert.throws(() => checkPull(repo, release.branch, "fix/other", main, edited), /chore\/prepare/);
  write("package.json", repo.file(edited, "package.json").replace("dbforester", "another"));
  assert.throws(() => checkPull(repo, release.branch, release.prepare, main, commit("unrelated metadata")), /版本之外/);
  write("unrelated.txt", "other");
  assert.throws(() => checkPull(repo, release.branch, release.prepare, main, commit("extra file")), /只允许/);
});

test("release preparation runs only on main with scoped permissions, existing PR checks stay read-only", () => {
  const wf = workflow("prepare-release");
  assert.equal(wf.on.workflow_dispatch.inputs.version.required, true);
  assert.deepEqual(wf.permissions, {});
  assert.equal(wf.jobs.prepare.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(wf.jobs.prepare.permissions, { contents: "write", "pull-requests": "write" });
  const ci = workflow("ci");
  assert.deepEqual(ci.permissions, { contents: "read" });
  assert.ok(ci.jobs.checks.steps.some((step: { run?: string }) => step.run?.includes("release/prepare.ts")));
});
