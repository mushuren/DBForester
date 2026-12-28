import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { GitHub } from "../../scripts/release/github.js";
import { Repository } from "../../scripts/release/repository.js";
import { releaseVersion } from "../../scripts/release/version.js";

export function workflow(name: string) {
  const { load } = createRequire(import.meta.url)("js-yaml");
  return load(readFileSync(".github/workflows/" + name + ".yml", "utf8"));
}

export function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dbforester-git-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bare = path.join(dir, "origin.git");
  const repo = new Repository(path.join(dir, "checkout"));
  mkdirSync(path.join(repo.cwd, "docs", "release-notes"), { recursive: true });
  repo.git("init", "--bare", "--initial-branch=main", bare);
  repo.git("init", "--initial-branch=main");
  repo.git("remote", "add", "origin", bare);
  repo.git("config", "core.autocrlf", "false");
  const write = (name: string, text: string) => writeFileSync(path.join(repo.cwd, name), text);
  const commit = (title: string) => {
    repo.git("add", "-A");
    repo.git("commit", "-m", title);
    return repo.sha("HEAD");
  };
  copyFileSync("docs/RELEASE.md", path.join(repo.cwd, "docs/RELEASE.md"));
  const pkg = { name: "dbforester", version: "0.0.0" };
  write("package.json", JSON.stringify(pkg, null, 2) + "\n");
  write("package-lock.json", JSON.stringify({ ...pkg, packages: { "": pkg } }, null, 2) + "\n");
  write("docs/release-notes/.gitkeep", "");
  const main = commit("base");
  repo.createBranch("main", main);

  const pulls: { head: string; base: string; title: string; body: string }[] = [];
  const api = new GitHub("owner/repo", "fixture", async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, "https://api.github.com/repos/owner/repo/pulls");
    if (init?.method === "POST") {
      pulls.push(JSON.parse(String(init.body)));
      return Response.json({ html_url: "https://example.org/pulls/" + pulls.length });
    }
    const branch = url.searchParams.get("head")!.split(":")[1];
    const index = pulls.findIndex(p => p.head === branch && p.base === url.searchParams.get("base"));
    return Response.json(index === -1 ? [] : [{
      state: "open", head: { sha: repo.remote("refs/heads/" + branch) }, html_url: "https://example.org/pulls/" + (index + 1),
    }]);
  });

  function mergePreparation(version: string) {
    const release = releaseVersion(version);
    repo.git("switch", "--detach", "refs/remotes/origin/" + release.prepare);
    write(release.notes, `# DBForester ${release.tag}\n\n\n\n## 新增功能\n\n- 支持批量管理。参阅[发布流程](../RELEASE.md)和[文档](..)。\n`);
    const source = commit("notes");
    repo.git("push", "origin", "HEAD:refs/heads/" + release.prepare);
    repo.git("switch", "--detach", "refs/remotes/origin/" + release.branch);
    repo.git("merge", "--no-ff", "-m", "prepare " + version, source);
    repo.git("push", "origin", "HEAD:refs/heads/" + release.branch);
    return repo.sha("HEAD");
  }
  return { dir, repo, write, commit, main, api, pulls, mergePreparation };
}
