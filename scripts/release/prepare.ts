import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import semver from "semver";
import { context, type GitHub } from "./github.js";
import { Repository } from "./repository.js";
import { checkNotes, checkOrder, manifests, notesTemplate, releaseVersion, setVersion, type Release } from "./version.js";

function changes(repo: Repository, base: string, head: string) {
  return repo.git("diff", "--name-only", "--no-renames", "-z", base, head).split("\0").filter(Boolean);
}

export function checkPreparation(repo: Repository, release: Release, base: string, head: string, allowDraft = false) {
  const files = [...manifests, release.notes];
  const diff = changes(repo, base, head);
  if (diff.length !== files.length || !files.every(file => diff.includes(file)) ||
      repo.git("ls-tree", base, "--", release.notes) ||
      !repo.git("ls-tree", head, "--", ...files).trim().split("\n").every(line => line.startsWith("100644 blob "))) {
    throw new Error("准备 PR 只允许修改两个版本文件并新增本版本发布说明");
  }
  if (!semver.gt(release.version, repo.version(base)) || repo.version(head) !== release.version) {
    throw new Error("版本未递增或与准备分支不符");
  }
  for (const file of manifests) {
    if (repo.file(head, file) !== setVersion(file, repo.file(base, file), release.version)) {
      throw new Error("不允许在准备 PR 修改版本之外的内容 " + file);
    }
  }
  if (!allowDraft) checkNotes(repo.file(head, release.notes), release);
}

export function checkPull(repo: Repository, baseBranch: string, headBranch: string, base: string, head: string) {
  if (!headBranch.startsWith("chore/prepare-")) {
    const changed = changes(repo, base, head);
    if (changed.some(file => file.startsWith("docs/release-notes/v")) || repo.version(base) !== repo.version(head)) {
      throw new Error("请通过 chore/prepare-<版本号> 分支准备发行");
    }
    return;
  }
  const release = releaseVersion(headBranch.slice("chore/prepare-".length));
  if (release.branch !== baseBranch) throw new Error("准备 PR 的目标分支错误");
  checkOrder(release, repo.tags());
  checkPreparation(repo, release, base, head);
}

async function publishedBase(repo: Repository, api: GitHub, tag: string) {
  const sha = repo.tagCommit(tag);
  const record = await api.get<{ draft: boolean; tag_name: string; published_at: string }>("releases/tags/" + tag);
  if (record.draft || !record.published_at || record.tag_name !== tag || repo.version(sha) !== tag.slice(1)) {
    throw new Error("上一版本尚未发行或标签与版本不符 " + tag);
  }
  return sha;
}

function preparationSummary(repository: string, release: Release, base: string, title: string) {
  const root = `https://github.com/${repository}`;
  const edit = `${root}/edit/${release.prepare}/${release.notes}`;
  const compare = `${root}/compare/${release.branch}...${release.prepare}`;
  const body = [
    `发布版本 \`${release.version}\`，发布基线 \`${base}\`，目标分支 \`${release.branch}\`。`,
    `请核对 \`package.json\` 和 \`package-lock.json\` 中的版本号及 \`${release.notes}\` 的内容，确认没有其他改动。`,
    "审核和 CI 检查通过后，使用 Merge commit 合并，随后自动构建并生成发布草稿。",
  ].join("\n\n");
  const query = new URLSearchParams({ quick_pull: "1", title, body });
  return [
    "## Release preparation completed",
    "",
    "| 项目 | 内容 |",
    "| --- | --- |",
    `| Version | \`${release.version}\` |`,
    `| Release branch | \`${release.branch}\` |`,
    `| Preparation branch | \`${release.prepare}\` |`,
    `| Release notes | \`${release.notes}\` |`,
    "",
    "**Next steps**",
    "",
    `1. **[Edit release notes](${edit})** — 替换占位符，删除空章节，将修改提交到准备分支。`,
    `2. **[Review changes](${compare})** — 确认仅修改两个版本文件并新增本次发布说明。`,
    `3. **[Create pull request](${compare}?${query})** — 打开预填表单，核对后点击 Create pull request 提交。`,
  ].join("\n");
}

export async function prepare(repo: Repository, api: GitHub, version: string, main: string) {
  const release = releaseVersion(version);
  const last = checkOrder(release, repo.tags());
  const previous = last ? "v" + last : release.previous;
  const anchor = previous ? await publishedBase(repo, api, previous) : main;
  const existing = repo.remote("refs/heads/" + release.branch);
  const base = existing ?? anchor;
  if (last && !existing) throw new Error("已有预发布历史但发布分支不存在，请核对是否已终止");
  if (previous && (!repo.contains(base, anchor) || repo.version(base) !== previous.slice(1))) {
    throw new Error("发布分支与上一发行版本不符");
  }
  if (!semver.gt(version, repo.version(base))) throw new Error("版本必须高于发布分支当前版本");
  const title = "chore(release): 准备发布 " + version;
  const prepared = repo.remote("refs/heads/" + release.prepare);
  if (!existing && prepared) throw new Error("存在来源不明的准备分支");
  const sha = prepared ?? repo.withTree(base, tree => {
    for (const file of manifests) {
      writeFileSync(path.join(tree.cwd, file), setVersion(file, tree.file(base, file), version));
    }
    const notes = path.join(tree.cwd, release.notes);
    mkdirSync(path.dirname(notes), { recursive: true });
    writeFileSync(notes, notesTemplate(tree.file(base, "docs/RELEASE.md"), release), { flag: "wx" });
    tree.git("add", "--", ...manifests, release.notes);
    tree.git("commit", "-m", title);
    return tree.sha("HEAD");
  });
  if (!repo.contains(sha, base)) throw new Error("准备分支基线已变化，请先更新准备分支");
  checkPreparation(repo, release, base, sha, true);
  if (!existing) repo.createBranch(release.branch, base);
  if (repo.remote("refs/heads/" + release.branch) !== base) throw new Error("发布分支已变化");
  if (!prepared) repo.createBranch(release.prepare, sha);
  return preparationSummary(api.repository, release, base, title);
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, GITHUB_HEAD_REF, GITHUB_BASE_REF, VERSION } = process.env;
  if (GITHUB_EVENT_NAME === "pull_request") {
    const repo = new Repository(process.cwd());
    checkPull(repo, GITHUB_BASE_REF!, GITHUB_HEAD_REF!, repo.sha("HEAD^1"), repo.sha("HEAD"));
  } else {
    const { api, repo, ref, sha, summary } = context();
    if (GITHUB_EVENT_NAME !== "workflow_dispatch" || ref !== "refs/heads/main" || repo.sha("HEAD") !== sha) {
      throw new Error("请从 main 运行 Prepare release");
    }
    summary(await prepare(repo, api, VERSION!, sha));
  }
}
