import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { manifests, projectVersion } from "./version.js";

export class Repository {
  constructor(readonly cwd: string) {}

  git(...args: string[]) {
    return execFileSync("git", [
      "-c", "user.name=github-actions[bot]",
      "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
      ...args,
    ], { cwd: this.cwd, encoding: "utf8", stdio: "pipe", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  }

  sha(ref: string) {
    return this.git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  }

  file(sha: string, name: string) {
    return this.git("show", sha + ":" + name).replaceAll("\r\n", "\n");
  }

  version(sha: string) {
    return projectVersion(this.file(sha, manifests[0]), this.file(sha, manifests[1]));
  }

  remote(ref: string) {
    return this.git("ls-remote", "origin", ref).split("\n")
      .map(line => line.split("\t")).find(([, name]) => name === ref)?.[0];
  }

  tagCommit(tag: string) {
    const ref = "refs/tags/" + tag;
    const sha = this.sha(ref);
    if (this.git("cat-file", "-t", ref).trim() !== "tag" || this.remote(ref + "^{}") !== sha ||
        this.remote(ref) !== this.git("rev-parse", "--verify", ref).trim()) {
      throw new Error("附注标签与远端记录不一致 " + tag);
    }
    return sha;
  }

  tags() {
    return this.git("tag", "--list", "v*").trim().split("\n").filter(Boolean);
  }

  contains(tip: string, commit: string) {
    return this.git("merge-base", tip, commit).trim() === commit;
  }

  createBranch(name: string, sha: string) {
    const ref = "refs/heads/" + name;
    if (this.remote(ref)) throw new Error("分支已存在，拒绝覆盖 " + name);
    this.git("push", "origin", sha + ":" + ref);
    if (this.remote(ref) !== sha) throw new Error("远端分支指向异常 " + name);
  }

  // All file writes and merge attempts use a private, detached checkout.
  withTree(sha: string, action: (tree: Repository) => string) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dbforester-release-"));
    try {
      this.git("worktree", "add", "--detach", "--quiet", dir, sha);
      return action(new Repository(dir));
    } finally {
      // Only this disposable worktree can contain an unfinished merge.
      try {
        this.git("worktree", "remove", "--force", dir);
      } catch {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
}
