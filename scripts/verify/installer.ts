import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { DesktopRuntime } from "./desktop-runtime.js";
import { root } from "./harness.js";

if (process.platform !== "win32" || process.arch !== "x64") throw new Error("此入口验收 Windows x64 安装包。");
const directory = path.join(root, "artifacts/desktop", "安装验收 " + Date.now());
const installDirectory = path.join(directory, "DBForester 桌面");
const version: string = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const installer = path.join(root, `out/desktop/win32-x64/DBForester-${version}-windows-x64-Setup.exe`);
const executable = path.join(installDirectory, "DBForester.exe");
const smokeDirectory = path.join(directory, "使用流程");
await fs.mkdir(directory, { recursive: true });
const sha256 = createHash("sha256").update(await fs.readFile(installer)).digest("hex");
const environment: NodeJS.ProcessEnv = { ...process.env, DESKTOP_EXECUTABLE: executable, DESKTOP_ACCEPTANCE_DIRECTORY: smokeDirectory };
for (const key of Object.keys(environment)) if (key.toLowerCase() === "path") delete environment[key];
environment.PATH = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const records: { name: string; status: string; milliseconds: number }[] = [];
async function run(file: string, args: string[], native = false) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { cwd: root, env: environment, shell: false, windowsHide: true,
      windowsVerbatimArguments: native, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(path.basename(file) + " 退出码：" + code)));
  });
}
async function check(name: string, action: () => Promise<void>) {
  const begin = performance.now();
  try { await action(); records.push({ name, status: "passed", milliseconds: performance.now() - begin }); }
  catch (error) { records.push({ name, status: "failed", milliseconds: performance.now() - begin }); throw error; }
}
try {
  await check("真实 Setup.exe 安装到中文与空格目录", async () => {
    await run(installer, ["/S", "/D=" + installDirectory], true);
    await fs.access(executable);
  });
  await fs.writeFile(path.join(root, "artifacts/desktop/installed.json"), JSON.stringify({ directory, installDirectory, executable, installer, sha256 }, null, 2));
  for (const suite of ["desktop", "desktop-lifecycle", "browser", "integration", "faults", "edges"])
    await check("已安装程序：" + suite, () => run(process.execPath, ["--import", "tsx", `scripts/verify/${suite}.ts`]));
  await check("卸载保留数据与重新安装", async () => {
    const home = path.join(smokeDirectory, "用户 数据");
    const dataFile = path.join(home, "data/dbforester.sqlite3");
    const before = await fs.readFile(dataFile);
    const instance = await fs.readFile(path.join(home, "data/instance.json"));
    await run(path.join(installDirectory, "Uninstall DBForester.exe"), ["/S", "_?=" + installDirectory], true);
    await assert.rejects(fs.access(executable), { code: "ENOENT" });
    assert.deepEqual(await fs.readFile(dataFile), before);
    assert.deepEqual(await fs.readFile(path.join(home, "data/instance.json")), instance);
    await run(installer, ["/S", "/D=" + installDirectory], true);
    await fs.access(executable);
    const runtime = new DesktopRuntime(home, executable);
    try {
      const page = await runtime.start();
      await page.getByRole("heading", { name: "登录管理工作台" }).waitFor();
    } finally { await runtime.close(); }
  });
} catch (error) { process.exitCode = 1; console.error(error); }
finally {
  await fs.writeFile(path.join(directory, "installer-results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "passed",
    environment: "win32-x64", installer, executable, sha256, pathIsolation: true, cleanOperatingSystem: "未执行", records }, null, 2));
  console.log("安装验收记录：" + directory);
}
