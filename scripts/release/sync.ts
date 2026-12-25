import { createHash } from "node:crypto";
import { lstatSync, writeFileSync } from "node:fs";
import path from "node:path";
import semver from "semver";
import { retryDownload } from "../desktop/download.js";
import { measure, packages } from "../verify/desktop-summary.js";
import { archiveName, checkAsset, sums, sumsName, tagMessage, type Asset, type FileDigest, type ReleaseRecord } from "./assets.js";
import { context, type GitHub } from "./github.js";
import type { Repository } from "./repository.js";
import { checkNotes, manifests, releaseVersion, setVersion, type Release } from "./version.js";

export async function verifyPublished(repo: Repository, api: GitHub, release: Release, sha: string, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0 || repo.tagCommit(release.tag) !== sha || repo.version(sha) !== release.version) {
    throw new Error("标签、发行提交或版本不符");
  }
  checkNotes(repo.file(sha, release.notes), release);
  const record = await api.get<ReleaseRecord>("releases/" + id);
  if (record.id !== id || record.draft || record.tag_name !== release.tag || record.prerelease !== Boolean(release.stage)) {
    throw new Error("公开发行记录或预发布标记与版本不符");
  }
  const assets = await api.get<Asset[]>(`releases/${id}/assets?per_page=100`);
  const expected = new Set([...packages.map(spec => archiveName(spec, release.version)), sumsName]);
  if (assets.length !== expected.size) throw new Error("发行附件数量不符");
  const installers: FileDigest[] = [];
  let manifest: FileDigest | undefined;
  for (const asset of assets) {
    if (!expected.delete(asset.name) || asset.size <= 0 || asset.state !== "uploaded") {
      throw new Error("发行附件缺失、重复或未上传完成");
    }
    const measured = await retryDownload(async () => {
      const response = await api.response("releases/assets/" + asset.id, { headers: { Accept: "application/octet-stream" } });
      return measure(response.body!);
    });
    const file = { name: asset.name, ...measured };
    checkAsset(asset, file);
    if (file.name === sumsName) manifest = file;
    else installers.push(file);
  }
  // Compare the freshly downloaded installers to both the public file and the original tag.
  const checksum = createHash("sha256").update(sums(installers)).digest("hex");
  if (manifest?.sha256 !== checksum ||
      repo.git("tag", "--list", release.tag, "--format=%(contents)").trimEnd() !== tagMessage(release, checksum)) {
    throw new Error("公开附件与校验文件或发行标签不符");
  }
}

function mergeHistory(repo: Repository, main: string, sha: string, title: string, existing?: string) {
  const current = repo.version(main);
  const target = repo.version(sha);
  const version = semver.gt(current, target) ? current : target;
  return repo.withTree(main, tree => {
    let conflicts: string[] = [];
    try {
      tree.git("merge", "--no-ff", "--no-commit", sha);
    } catch (error) {
      conflicts = tree.git("diff", "--name-only", "-z", "--diff-filter=U").split("\0").filter(Boolean);
      if (!conflicts.length) throw error;
      if (conflicts.some(file => !manifests.includes(file))) throw new Error("主干同步发生冲突，请人工核对 " + conflicts.join(", "));
    }
    for (const file of manifests) {
      const name = path.join(tree.cwd, file);
      if (!lstatSync(name).isFile()) throw new Error("版本文件类型错误 " + file);
      let text: string;
      if (conflicts.includes(file)) {
        // Only resolve if one side differs from the merge base by version alone.
        const [base, ours, theirs] = [1, 2, 3].map(stage => setVersion(file, tree.file(":" + stage, file), version));
        if (base !== ours && base !== theirs && ours !== theirs) throw new Error("版本文件含其他冲突 " + file);
        text = base === ours ? theirs : ours;
      } else {
        text = setVersion(file, tree.file("", file), version);
      }
      writeFileSync(name, text);
    }
    tree.git("add", "--", ...manifests);
    const result = tree.git("write-tree").trim();
    if (tree.version(result) !== version) throw new Error("同步后版本不符");
    if (existing) {
      if (tree.git("rev-parse", existing + "^{tree}").trim() !== result) throw new Error("已有同步分支内容已变化");
      return existing;
    }
    tree.git("commit", "-m", title);
    return tree.sha("HEAD");
  });
}

export async function syncHistory(repo: Repository, api: GitHub, release: Release, sha: string) {
  repo.git("fetch", "--no-tags", "origin", "refs/heads/main");
  const main = repo.sha("FETCH_HEAD");
  if (repo.tagCommit(release.tag) !== sha) throw new Error("发行标签已变化");
  if (repo.contains(main, sha)) return;
  const title = "chore(release): 同步 " + release.version + " 发布历史";
  const existing = repo.remote("refs/heads/" + release.sync);
  let base = main;
  if (existing) {
    const parents = repo.git("show", "-s", "--format=%P", existing).trim().split(" ");
    if (parents.length !== 2 || parents[1] !== sha || !repo.contains(main, parents[0])) {
      throw new Error("已有同步分支来源不符，禁止覆盖");
    }
    base = parents[0];
  }
  const head = mergeHistory(repo, base, sha, title, existing);
  if (repo.remote("refs/heads/main") !== main) throw new Error("同步期间主干已变化，请重试");
  if (!existing) repo.createBranch(release.sync, head);
  return api.pull(release.sync, head, "main", title, [
    `已复核 ${release.tag} 的七个安装包和 SHA256SUMS.txt。`,
    `从主干 ${base} 合入发行提交 ${sha}。请核对主干后续功能、版本号及 CI，使用 Merge commit 合并。`,
  ].join("\n\n"));
}

if (import.meta.main) {
  const { repo, api, ref, sha, summary } = context();
  if (process.env.GITHUB_EVENT_NAME !== "release" || !ref.startsWith("refs/tags/v")) throw new Error("缺少发行标签");
  const release = releaseVersion(ref.slice("refs/tags/v".length));
  await verifyPublished(repo, api, release, sha, Number(process.env.RELEASE_ID));
  const link = await syncHistory(repo, api, release, sha);
  summary(link ? `[审核 ${release.tag} 主干同步 PR](${link})` : `${release.tag} 已同步至 main。`);
}
