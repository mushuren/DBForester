import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { archive, draftContent, tagMessage, uploadDraft } from "./assets.js";
import { context, type GitHub } from "./github.js";
import { releaseLinks } from "./links.js";
import { checkPreparation } from "./prepare.js";
import type { Repository } from "./repository.js";
import { checkNotes, checkOrder, releaseVersion, type Release } from "./version.js";

interface Pull {
  merged_at: string | null;
  merge_commit_sha: string;
  base: { ref: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}

interface CIRun {
  head_sha: string;
  head_branch: string;
  event: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

function checkTip(repo: Repository, release: Release, sha: string) {
  if (repo.remote("refs/heads/" + release.branch) !== sha) throw new Error("发布分支已变化，请停止本轮发行");
}

export function releaseCommit(repo: Repository, ref: string, sha: string, before: string) {
  const release = releaseVersion(repo.version(sha));
  const parents = repo.git("show", "-s", "--format=%P", sha).trim().split(" ");
  if (ref !== "refs/heads/" + release.branch || parents.length !== 2 || parents[0] !== before) {
    throw new Error("只允许发布目标分支上的准备 PR 合并提交");
  }
  checkTip(repo, release, sha);
  const tags = repo.tags();
  if (tags.includes(release.tag) && repo.tagCommit(release.tag) !== sha) throw new Error("标签指向其他提交");
  checkOrder(release, tags.filter(tag => tag !== release.tag));
  checkPreparation(repo, release, before, sha);
  return { release, source: parents[1] };
}

async function ciRun(api: GitHub, release: Release, sha: string) {
  const query = new URLSearchParams({ branch: release.branch, head_sha: sha, event: "push", per_page: "1" });
  const { workflow_runs: runs } = await api.get<{ workflow_runs: CIRun[] }>("actions/workflows/ci.yml/runs?" + query);
  const run = runs[0];
  if (run && (run.head_sha !== sha || run.head_branch !== release.branch || run.event !== "push")) {
    throw new Error("CI 与本次提交不符");
  }
  if (run?.status !== "completed") return false;
  if (run.conclusion !== "success") throw new Error("CI 未通过 " + run.html_url);
  return true;
}

export async function verifyMerge(api: GitHub, release: Release, sha: string, source: string, wait = () => sleep(15_000)) {
  const pulls = await api.get<Pull[]>("commits/" + sha + "/pulls");
  if (!pulls.some(pr => pr.merged_at && pr.merge_commit_sha === sha && pr.base.ref === release.branch &&
      pr.head.repo?.full_name === api.repository && pr.head.ref === release.prepare && pr.head.sha === source)) {
    throw new Error("未找到本仓库中与发行提交对应的已合并准备 PR");
  }
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await ciRun(api, release, sha)) return;
    await wait();
  }
  throw new Error("等待发行提交的 CI 超时，请核对 CI 记录后重试");
}

function annotate(repo: Repository, release: Release, sha: string, checksum: string) {
  const ref = "refs/tags/" + release.tag;
  const message = tagMessage(release, checksum);
  if (!repo.remote(ref)) {
    repo.git("tag", "-a", release.tag, sha, "-m", message);
    repo.git("push", "origin", ref + ":" + ref);
  }
  if (repo.tagCommit(release.tag) !== sha || repo.git("tag", "--list", release.tag, "--format=%(contents)").trimEnd() !== message) {
    throw new Error("已有标签与发行提交或安装包摘要不符，禁止覆盖");
  }
}

export async function createDraft(repo: Repository, api: GitHub, release: Release, sha: string, id: number) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "dbforester-draft-"));
  try {
    const run = { sha, id, version: release.version, url: `https://github.com/${api.repository}/actions/runs/${id}` };
    const { files, checksum } = await archive(api, run, directory);
    const source = checkNotes(repo.file(sha, release.notes), release);
    const directories = new Set(repo.git("ls-tree", "-rdz", "--name-only", sha).split("\0").map(encodeURI));
    const notes = releaseLinks(source, { repository: api.repository, sha, notesPath: release.notes, directories });
    if (!await ciRun(api, release, sha)) throw new Error("提交的 CI 已重新运行，请等待完成");
    checkTip(repo, release, sha);
    annotate(repo, release, sha, checksum);
    return await uploadDraft(api, draftContent(release, sha, notes, files), files, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { repo, api, ref, sha, summary } = context();
  if (process.env.GITHUB_EVENT_NAME !== "push" || repo.sha("HEAD") !== sha) throw new Error("发布提交与事件不符");
  const { release, source } = releaseCommit(repo, ref, sha, process.env.BEFORE!);
  if (process.argv[2] === "verify") {
    await verifyMerge(api, release, sha, source);
    summary(`已核对 ${release.tag} 的准备 PR 及 CI，构建提交为 ${sha}。`);
  } else if (process.argv[2] === "draft") {
    const link = await createDraft(repo, api, release, sha, Number(process.env.GITHUB_RUN_ID));
    summary(`[审核 ${release.tag} 草稿及八份附件](${link})。确认前请勿点击 Publish release。`);
  } else {
    throw new Error("未指定发行步骤");
  }
}
