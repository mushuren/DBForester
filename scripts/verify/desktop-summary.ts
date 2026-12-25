import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { retryDownload } from "../desktop/download.js";
import { installerName, resource, resources, root, type DesktopResource, type Target } from "../desktop/resources.js";

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
  digest: string;
  workflow_run?: { id: number; head_sha: string };
}

export interface Run {
  id: number;
  sha: string;
  url: string;
  version: string;
}

export const packages = (Object.keys(resources) as Target[]).flatMap(target =>
  target.startsWith("linux-") ? [resource(target, "deb"), resource(target, "rpm")] : [resource(target)]);

class CheckError extends Error {}

export async function measure(stream: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, sha256: hash.digest("hex") };
}

// Only stream the expected installer, never extract arbitrary archive paths.
export async function inspectArchive(zip: string, artifact: Artifact, spec: DesktopResource, run: Run, output?: string) {
  const archive = await measure(createReadStream(zip));
  if (archive.size !== artifact.size_in_bytes || "sha256:" + archive.sha256 !== artifact.digest) {
    throw new CheckError("压缩包大小或摘要不符");
  }
  // Windows ships bsdtar with ZIP support. Git for Windows need not include unzip.
  const windows = process.platform === "win32";
  const reader = windows ? path.join(process.env.SystemRoot!, "System32", "tar.exe") : "unzip";
  const extract = (entry: string) => [windows ? "-xOf" : "-p", zip, entry];
  const read = (entry: string) => JSON.parse(execFileSync(reader, extract(entry), {
    cwd: path.dirname(zip), encoding: "utf8", stdio: "pipe",
  }));
  const source = read("dist/desktop/build-info.json");
  if (source.dirty !== false || source.commit !== run.sha) throw new CheckError("构建源码不符");
  const platform = read(`artifacts/desktop/platform-${spec.target}-${spec.format}-*/platform-results.json`);
  if (platform.status !== "passed" || platform.target !== spec.target || platform.format !== spec.format || platform.version !== run.version) {
    throw new CheckError("平台验收记录不符");
  }
  const entry = "out/desktop/" + path.basename(spec.output) + "/" + installerName(spec, run.version);
  const entries = execFileSync(reader, [windows ? "-tf" : "-Z1", zip], { encoding: "utf8", stdio: "pipe" }).split(/\r?\n/);
  if (entries.filter(name => name === entry).length !== 1) throw new CheckError("安装包缺失或重复");
  const child = spawn(reader, extract(entry), { stdio: ["ignore", "pipe", "ignore"] });
  const [[code], installer] = await Promise.all([
    once(child, "close"),
    output
      ? pipeline(child.stdout, createWriteStream(output, { flags: "wx" })).then(() => measure(createReadStream(output)))
      : measure(child.stdout),
  ]);
  if (code !== 0 || !installer.size) throw new CheckError("安装包读取失败");
  if (spec.format === "exe") {
    const result = read("artifacts/desktop/*/installer-results.json");
    if (result.status !== "passed" || result.sha256 !== installer.sha256) throw new CheckError("安装验收与 EXE 不符");
  }
  return installer;
}

export async function summarize(run: Run, artifacts: Artifact[], inspect: (artifact: Artifact, spec: DesktopResource) => Promise<{ size: number; sha256: string }>) {
  const rows = [
    "| 构建产物下载 | 安装包 | 大小 | 安装包 SHA-256 | 核验 |",
    "| --- | --- | ---: | --- | --- |",
  ];
  const checked: { spec: DesktopResource; size: number; sha256: string }[] = [];
  for (const spec of packages) {
    const name = spec.artifact;
    const file = installerName(spec, run.version);
    const matches = artifacts.filter(item => item.name === name);
    try {
      if (matches.length !== 1) throw new CheckError(matches.length ? "产物重复" : "缺少产物");
      const [artifact] = matches;
      if (artifact.expired) throw new CheckError("产物已过期");
      if (!Number.isSafeInteger(artifact.id) || artifact.id < 1 || artifact.workflow_run?.id !== run.id || artifact.workflow_run.head_sha !== run.sha) {
        throw new CheckError("运行或提交不符");
      }
      const { size, sha256 } = await inspect(artifact, spec);
      rows.push(`| [${name}](${run.url}/artifacts/${artifact.id}) | \`${file}\` | ${(size / 1048576).toFixed(2)} MiB | \`${sha256}\` | 通过 |`);
      checked.push({ spec, size, sha256 });
    } catch (error) {
      const reason = error instanceof CheckError ? error.message : "下载或读取验收记录失败";
      rows.push(`| ${name} | \`${file}\` | — | — | ${reason} |`);
    }
  }
  const heading = `## 桌面安装包 · ${checked.length}/${packages.length}\n\n版本 \`${run.version}\` · 提交 \`${run.sha}\` · [运行 #${run.id}](${run.url})\n\n`;
  return { checked, ok: checked.length === packages.length, markdown: heading + rows.join("\n") + "\n" };
}

export async function collectDesktop(run: Run, api: (route: string) => Promise<Response>, output?: (spec: DesktopResource) => string) {
  // The run endpoint also lists artifacts kept from earlier successful attempts.
  const artifacts: Artifact[] = [];
  for (let page = 1; ; page++) {
    const result = await retryDownload(async () => (await api(`runs/${run.id}/artifacts?per_page=100&page=${page}`)).json()) as { artifacts: Artifact[]; total_count: number };
    artifacts.push(...result.artifacts);
    if (artifacts.length >= result.total_count || !result.artifacts.length) break;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-summary-"));
  const zip = path.join(directory, "artifact.zip");
  try {
    return await summarize(run, artifacts, async (artifact, spec) => {
      await retryDownload(async () => {
        const response = await api(`artifacts/${artifact.id}/zip`);
        await pipeline(response.body!, createWriteStream(zip));
      });
      return inspectArchive(zip, artifact, spec, run, output?.(spec));
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const env = process.env;
  const run = {
    id: Number(env.GITHUB_RUN_ID), sha: env.GITHUB_SHA!,
    url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    version: JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).version,
  };
  const api = async (route: string) => {
    const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/${route}`, {
      headers: { Authorization: "Bearer " + env.GH_TOKEN }, signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Object.assign(new CheckError("GitHub HTTP " + response.status), { status: response.status });
    }
    return response;
  };
  const summary = await collectDesktop(run, api);
  console.log(summary.markdown);
  await fs.appendFile(env.GITHUB_STEP_SUMMARY!, summary.markdown);
  if (!summary.ok || env.PACKAGE_RESULT !== "success") process.exitCode = 1;
}
