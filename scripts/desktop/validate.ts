import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { packageName } from "../../src/shared/brand.js";
import { installerName, root, toolNames, type DesktopResource } from "./resources.js";

const run = promisify(execFile);

export async function checkArchive(file: string, spec: DesktopResource) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== spec.sha256) throw new Error("官方工具归档校验失败：" + file);
}

export async function checkNativeBinaries(spec: DesktopResource) {
  const electron = path.join(root, "node_modules/electron");
  const binary = (await fs.readFile(path.join(electron, "path.txt"), "utf8")).trim();
  const { stdout } = await run(path.join(electron, "dist", binary), ["-p", "process.platform + '-' + process.arch"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, timeout: 30000,
  });
  if (stdout.trim() !== spec.target) throw new Error("Electron 系统或架构与目标不符：" + stdout.trim());

  const os = process.platform === "win32" ? "windows" : process.platform;
  const arch = spec.arch === "x64" ? "amd64" : "arm64";
  for (const name of toolNames) {
    const executable = path.join(spec.tools, "bin", name + (os === "windows" ? ".exe" : ""));
    const result = await run(executable, ["--version"], { windowsHide: true, timeout: 15000 });
    const lines = result.stdout.split(/\r?\n/).map(line => line.trim());
    if (!lines.includes(name + " version: " + spec.release) || !lines.includes("os: " + os) || !lines.includes("arch: " + arch)) {
      throw new Error("官方工具版本、系统或架构与目标不符：" + name);
    }
  }
}

export function checkLinuxMetadata(spec: DesktopResource, version: string, fields: readonly string[]) {
  if (spec.format !== "deb" && spec.format !== "rpm") throw new Error("需要 Linux 安装包。");
  const arch = spec.format === "deb"
    ? spec.arch === "x64" ? "amd64" : "arm64"
    : spec.arch === "x64" ? "x86_64" : "aarch64";
  // electron-builder 使用 ~ 确保预发布排在同版本正式版之前。
  const expected = [packageName, version.replaceAll("-", "~"), arch];
  if (fields.length !== expected.length || expected.some((value, i) => fields[i] !== value)) {
    throw new Error(`安装包名称、版本或架构错误：${fields.join(" / ")}，预期 ${expected.join(" / ")}`);
  }
}

export async function checkInstaller(spec: DesktopResource, version: string, built?: readonly string[]) {
  const file = path.resolve(spec.output, installerName(spec, version));
  if (built && !built.some(item => path.resolve(item) === file)) throw new Error("本次构建未生成预期安装包：" + file);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !stat.size) throw new Error("安装包为空或不是普通文件：" + file);
  if (spec.format === "deb" || spec.format === "rpm") {
    const fields = spec.format === "deb"
      ? await Promise.all(["Package", "Version", "Architecture"].map(async key =>
          (await run("dpkg-deb", ["--field", file, key])).stdout.trim()))
      : (await run("rpm", ["-qp", "--queryformat", "%{NAME}\\n%{VERSION}\\n%{ARCH}", file])).stdout.trim().split("\n");
    checkLinuxMetadata(spec, version, fields);
  }
  return file;
}
