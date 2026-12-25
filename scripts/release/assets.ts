import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { installerName, type DesktopResource } from "../desktop/resources.js";
import { productName } from "../../src/shared/brand.js";
import { collectDesktop, type Run } from "../verify/desktop-summary.js";
import type { GitHub } from "./github.js";
import type { Release } from "./version.js";

export const sumsName = "SHA256SUMS.txt";
export interface FileDigest { name: string; size: number; sha256: string }
export interface Asset { id: number; name: string; state: string; size: number; digest: string }
export interface ReleaseRecord {
  id: number;
  draft: boolean;
  tag_name: string;
  name: string;
  body: string;
  prerelease: boolean;
  html_url: string;
}

export function archiveName(spec: DesktopResource, version: string) {
  const name = installerName(spec, version);
  return spec.format === "exe" ? name : name.replace(productName + "-", `${productName}-${version}-`);
}

export function sums(files: FileDigest[]) {
  return [...files].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(file => `${file.sha256}  ${file.name}\n`).join("");
}

export async function archive(api: GitHub, run: Run, directory: string) {
  const result = await collectDesktop(run, route => api.response("actions/" + route),
    spec => path.join(directory, archiveName(spec, run.version)));
  if (!result.ok) throw new Error("发行文件未通过核验\n" + result.markdown);
  const files = result.checked.map(({ spec, size, sha256 }) => ({ name: archiveName(spec, run.version), size, sha256 }));
  const manifest = sums(files);
  await writeFile(path.join(directory, sumsName), manifest, { flag: "wx" });
  const checksum = createHash("sha256").update(manifest).digest("hex");
  files.push({ name: sumsName, size: Buffer.byteLength(manifest), sha256: checksum });
  return { files, checksum };
}

export function tagMessage(release: Release, checksum: string) {
  return `发布 ${productName} ${release.version}\n\n${sumsName} SHA-256: ${checksum}`;
}

export function draftContent(release: Release, sha: string, notes: string, files: FileDigest[]) {
  return {
    tag_name: release.tag, target_commitish: sha, name: productName + " " + release.tag,
    draft: true, prerelease: Boolean(release.stage),
    body: [
      notes, "## 安装与校验",
      "源提交 " + sha,
      "Windows 和 macOS 安装包未使用发布者证书签名，macOS 应用未经 Apple 公证。",
      files.map(file => "- " + file.name).join("\n"),
      "按系统及 CPU 架构选择一个安装包。下载 SHA256SUMS.txt，使用 Get-FileHash、sha256sum 或 shasum -a 256 计算安装包的 SHA-256，与对应文件名所在行逐字核对。",
    ].join("\n\n"),
  };
}

export async function findRelease(api: GitHub, tag: string) {
  // The by-tag endpoint only lists public releases. Include drafts on retries.
  for (let page = 1; ; page++) {
    const rows = await api.get<ReleaseRecord[]>("releases?per_page=100&page=" + page);
    const matches = rows.filter(row => row.tag_name === tag);
    if (matches.length > 1) throw new Error("同一标签有多份发行记录");
    if (matches.length || rows.length < 100) return matches[0];
  }
}

export function checkAsset(asset: Asset, file: FileDigest) {
  if (asset.state !== "uploaded" || asset.name !== file.name || asset.size !== file.size || asset.digest !== "sha256:" + file.sha256) {
    throw new Error("附件不完整或摘要不符 " + file.name);
  }
}

export async function uploadDraft(api: GitHub, content: ReturnType<typeof draftContent>, files: FileDigest[], directory: string) {
  const record = await findRelease(api, content.tag_name) ?? await api.post<ReleaseRecord>("releases", content);
  function checkDraft(item: ReleaseRecord) {
    if (!item.draft || item.id !== record.id || item.tag_name !== content.tag_name || item.name !== content.name ||
        item.prerelease !== content.prerelease || item.body?.replaceAll("\r\n", "\n") !== content.body) {
      throw new Error("版本已发布或草稿与本次发行不符，禁止覆盖");
    }
  }
  checkDraft(record);
  const route = "releases/" + record.id;
  const assets = () => api.get<Asset[]>(route + "/assets?per_page=100");
  const existing = await assets();
  const missing = new Map(files.map(file => [file.name, file]));
  const interrupted: Asset[] = [];
  if (new Set(existing.map(asset => asset.name)).size !== existing.length) throw new Error("草稿附件重名");
  for (const asset of existing) {
    const file = missing.get(asset.name);
    if (!file) throw new Error("草稿含意外附件 " + asset.name);
    // A failed GitHub upload (502) may leave an empty starter occupying the name.
    if (asset.state === "starter" && asset.size === 0) interrupted.push(asset);
    else {
      checkAsset(asset, file);
      missing.delete(asset.name);
    }
  }
  for (const asset of interrupted) {
    checkDraft(await api.get<ReleaseRecord>(route));
    const resource = "releases/assets/" + asset.id;
    const current = await api.get<Asset>(resource);
    if (current.state !== "starter" || current.size !== 0 || current.name !== asset.name) {
      throw new Error("未完成的上传状态已变化，请核对草稿");
    }
    await api.response(resource, { method: "DELETE" });
  }
  for (const file of missing.values()) {
    checkDraft(await api.get<ReleaseRecord>(route));
    const blob = await openAsBlob(path.join(directory, file.name));
    const asset = await api.post<Asset>(route + "/assets?name=" + encodeURIComponent(file.name), blob);
    checkAsset(asset, file);
  }
  const uploaded = await assets();
  if (uploaded.length !== files.length) throw new Error("草稿附件数量不符");
  for (const file of files) {
    const asset = uploaded.find(item => item.name === file.name);
    if (!asset) throw new Error("草稿缺少附件 " + file.name);
    checkAsset(asset, file);
  }
  checkDraft(await api.get<ReleaseRecord>(route));
  return record.html_url;
}
