import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { downloadFile } from "./download.js";
import { checkArchive } from "./validate.js";
import path from "node:path";
import { spawn } from "node:child_process";
import { root, resource, target, toolNames } from "./resources.js";

async function run(file: string, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { cwd: root, shell: false, windowsHide: true, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`${file} 执行失败：${code}`)));
  });
}

const selected = target(), spec = resource(selected);
await fs.mkdir(spec.directory, { recursive: true });
const archive = path.join(spec.directory, spec.name + "." + spec.extension);
const extract = await fs.mkdtemp(path.join(spec.directory, "extract-"));
try {
  const local = process.env.MONGO_TOOLS_ARCHIVE;
  if (local || !existsSync(archive)) {
    const partial = path.join(extract, "archive.partial");
    if (local) await fs.copyFile(path.resolve(local), partial);
    else {
      console.log("下载 MongoDB 官方工具：" + selected + " " + spec.format);
      await downloadFile(spec.url, partial);
    }
    await checkArchive(partial, spec);
    await fs.rename(partial, archive);
  } else {
    await checkArchive(archive, spec);
  }
  await run(process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe") : "tar", ["-xf", archive, "-C", extract]);
  const source = path.join(extract, spec.name);
  for (const name of toolNames) await fs.access(path.join(source, "bin", name + (process.platform === "win32" ? ".exe" : "")));
  for (const license of ["LICENSE.md", "THIRD-PARTY-NOTICES"]) await fs.access(path.join(source, license));
  await fs.cp(source, spec.tools, { recursive: true });
  await fs.writeFile(path.join(spec.tools, "source.json"), JSON.stringify({ target: selected, url: spec.url, sha256: spec.sha256, tools: toolNames }, null, 2) + "\n");
} finally {
  if (path.dirname(path.resolve(extract)) !== path.resolve(spec.directory)) throw new Error("无效的解压目录。");
  await fs.rm(extract, { recursive: true, force: true });
}
await run(process.execPath, [path.join(root, "node_modules/electron/install.js")]);
console.log("桌面运行环境与官方工具已准备：" + selected);
