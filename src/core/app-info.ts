import { readFile } from "node:fs/promises";
import semver from "semver";
import type { AppInfo } from "../shared/app-info.js";
import { productName } from "../shared/brand.js";

export async function readAppInfo(file: string, installed?: Pick<AppInfo, "name" | "version">): Promise<AppInfo> {
  let record: unknown;
  try {
    record = JSON.parse(await readFile(file, "utf8"));
  } catch {
    // Missing build metadata must not prevent the service or desktop from starting.
  }
  const data = record && typeof record === "object" ? record as Record<string, unknown> : {};
  const { builtAt, commit, version } = data;
  return {
    name: installed?.name ?? productName,
    description: "面向 MongoDB 的数据库管理工具",
    version: installed?.version ?? (typeof version === "string" && semver.valid(version) ? version : "未提供"),
    platform: process.platform,
    arch: process.arch,
    build: {
      builtAt: typeof builtAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(builtAt) && Number.isFinite(Date.parse(builtAt)) ? builtAt : null,
      commit: typeof commit === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ? commit : null,
    },
  };
}
