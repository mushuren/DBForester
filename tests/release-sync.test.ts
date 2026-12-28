import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { GitHub } from "../scripts/release/github.js";
import { prepare } from "../scripts/release/prepare.js";
import { createDraft, releaseCommit, verifyMerge } from "../scripts/release/release.js";
import { syncHistory, verifyPublished } from "../scripts/release/sync.js";
import { manifests, releaseVersion, setVersion } from "../scripts/release/version.js";
import { desktopArchives } from "./helpers/desktop-archives.js";
import { fixture, workflow } from "./helpers/release.js";

test("RC1, RC2, stable and patch use manual preparation PRs and automatic sync PRs", async t => {
  const env = fixture(t);
  const { repo, write, commit, mergePreparation, pulls } = env;
  const published = new Set<string>();
  const api = new GitHub("owner/repo", "fixture", (url, init) => {
    const tag = String(url).split("/releases/tags/")[1];
    if (tag && published.has(tag)) return Promise.resolve(Response.json({ tag_name: tag, published_at: "2026-01-01", draft: false }));
    return env.api.request(url, init);
  });
  let main = env.main;
  let base = main;
  for (const version of ["0.1.0-rc.1", "0.1.0-rc.2", "0.1.0", "0.1.1"]) {
    const release = releaseVersion(version);
    await prepare(repo, api, version, main);
    assert.equal(pulls.length, published.size);
    assert.equal(repo.remote("refs/heads/" + release.branch), base);
    const sha = mergePreparation(version);
    const { source } = releaseCommit(repo, "refs/heads/" + release.branch, sha, base);
    const dir = path.join(env.dir, version);
    mkdirSync(dir);
    const mock = desktopArchives(dir, release, sha, source);
    await verifyMerge(mock.api, release, sha, source);
    await createDraft(repo, mock.api, release, sha, 42);
    assert.equal(mock.records[0].draft, true);
    assert.equal(mock.records[0].prerelease, version.includes("-rc."));
    const verify = () => verifyPublished(repo, mock.api, release, sha, 55);
    await assert.rejects(verify(), /公开发行/);
    mock.records[0].draft = false;
    published.add(release.tag);
    if (version === "0.1.0-rc.1") {
      await assert.rejects(verifyPublished(repo, mock.api, release, main, 55), /发行提交/);
      mock.records[0].prerelease = false;
      await assert.rejects(verify(), /预发布标记/);
      mock.records[0].prerelease = true;
      const item = mock.assets[0];
      const original = mock.data.get(item.name)!;
      mock.data.set(item.name, Buffer.from("corrupt"));
      await assert.rejects(verify(), /摘要不符/);
      mock.data.set(item.name, original);
      const tag = repo.git("tag", "-l", release.tag, "--format=%(contents)").trimEnd();
      assert.ok(tag.includes("SHA256SUMS.txt SHA-256: "));
      assert.equal(repo.remote("refs/heads/" + release.sync), undefined);
      write("late-fix.txt", "for RC2");
      base = commit("later release fix");
      repo.git("push", "origin", "HEAD:refs/heads/" + release.branch);
    } else {
      base = sha;
    }
    await verify();
    repo.git("switch", "--detach", main);
    if (version === "0.1.0-rc.1") {
      write("future.txt", "next feature");
      main = commit("later main feature");
      repo.git("push", "origin", "HEAD:refs/heads/main");
    }
    const link = await syncHistory(repo, api, release, sha);
    if (version === "0.1.0-rc.1") assert.equal(await syncHistory(repo, api, release, sha), link);
    assert.equal(pulls.length, published.size);
    assert.equal(pulls.at(-1)?.head, release.sync);
    assert.equal(pulls.at(-1)?.base, "main");
    const sync = repo.remote("refs/heads/" + release.sync)!;
    assert.equal(repo.sha(sync + "^1"), main);
    assert.equal(repo.sha(sync + "^2"), sha);
    assert.equal(repo.file(sync, "future.txt"), "next feature");
    assert.equal(Boolean(repo.git("ls-tree", sync, "--", "late-fix.txt")), version !== "0.1.0-rc.1");
    assert.equal(repo.version(sync), version === "0.1.1" ? "0.2.0-rc.1" : version);
    assert.equal(repo.remote("refs/heads/main"), main);
    repo.git("merge", "--no-ff", "-m", "sync " + version, sync);
    main = repo.sha("HEAD");
    repo.git("push", "origin", "HEAD:refs/heads/main");
    assert.ok(repo.contains(main, sha));
    if (version === "0.1.0") {
      assert.equal(await syncHistory(repo, api, release, sha), undefined);
      for (const file of manifests) write(file, setVersion(file, repo.file(main, file), "0.2.0-rc.1"));
      main = commit("main moves to the next feature release");
      repo.git("push", "origin", "HEAD:refs/heads/main");
    }
    t.diagnostic(release.tag + " verified with seven downloads and a tagged merge into main");
  }
  assert.deepEqual(repo.tags().sort(), [...published].sort());
});

test("unrelated merge conflicts abort sync without pushing or editing either branch", async t => {
  const { repo, main, write, commit, api, pulls } = fixture(t);
  const release = releaseVersion("1.0.0");
  write("shared.txt", "main");
  const next = commit("main");
  repo.git("push", "origin", "HEAD:refs/heads/main");
  repo.git("switch", "--detach", main);
  write("shared.txt", "release");
  const sha = commit("release");
  repo.git("tag", "-a", release.tag, sha, "-m", "conflict");
  repo.git("push", "origin", "refs/tags/" + release.tag);
  await assert.rejects(syncHistory(repo, api, release, sha), /冲突/);
  assert.equal(repo.remote("refs/heads/main"), next);
  assert.equal(repo.remote("refs/heads/" + release.sync), undefined);
  assert.equal(repo.tagCommit(release.tag), sha);
  assert.equal(pulls.length, 0);
  assert.equal(repo.git("status", "--porcelain"), "");
});

test("publications including pre-releases trigger one sync workflow using the main branch implementation", () => {
  const wf = workflow("sync-release");
  assert.deepEqual(wf.on, { release: { types: ["published"] } });
  assert.equal(wf.jobs.sync.steps[0].with.ref, "main");
  assert.deepEqual(wf.jobs.sync.permissions, { contents: "write", "pull-requests": "write" });
  for (const name of ["prepare-release", "release", "sync-release"]) {
    const { jobs, permissions } = workflow(name);
    assert.deepEqual(permissions, {});
    for (const job of Object.values(jobs) as { steps?: { uses?: string; run?: string }[] }[]) {
      for (const step of job.steps ?? []) {
        if (step.uses) assert.match(step.uses, /^actions\/[\w-]+@[a-f0-9]{40}$/);
        if (step.run) assert.ok(!step.run.includes("${{"));
      }
    }
  }
});
