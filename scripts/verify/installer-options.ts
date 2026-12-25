import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { Platform, Arch } from "electron-builder";
import { windowsAppIcon, windowsInstallerOptions } from "../desktop/windows-installer.js";
import { buildDesktop } from "../desktop/windows-manifest.js";
import { installerDataFixture } from "./installer-data.js";
import { assertShortcut, shortcutPaths } from "./windows-shortcuts.js";
import { root } from "../desktop/resources.js";

// Exercise the actual NSIS template/hooks with a unique product identity. The
// fixture only records launches; it cannot open the user's DBForester data.
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("需要 Windows x64。");
const directory = path.join(root, "artifacts/desktop", "installer-options-" + Date.now());
const project = path.join(directory, "fixture");
const fixture = await installerDataFixture("installer");
const { productName } = fixture;
const installDirectory = path.join(directory, "中文 空格", productName);
const shortcutName = "DBForester 安装验收 " + path.basename(directory);
const executable = path.join(installDirectory, productName + ".exe");
const launched = path.join(directory, "launches.jsonl");
const records: { name: string; status: string }[] = [];
async function run(file: string, args: string[], expected = 0) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, windowsVerbatimArguments: true, stdio: "inherit" });
    const timer = setTimeout(() => { child.kill(); reject(new Error("安装进程超时：" + file)); }, 180000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => { clearTimeout(timer); code === expected ? resolve() : reject(new Error("安装退出码：" + code)); });
  });
}
async function check(name: string, action: () => Promise<void>) {
  try { await action(); await fixture.verifyBoth(); records.push({ name, status: "passed" }); console.log("通过：" + name); }
  catch (error) { records.push({ name, status: "failed" }); throw error; }
}
async function exists(file: string) { return fs.access(file).then(() => true, () => false); }
const { desktop, startMenu } = await shortcutPaths(shortcutName);
async function shortcuts(menu: boolean, desk: boolean) {
  for (const [file, expected] of [[startMenu, menu], [desktop, desk]] as const) {
    assert.equal(await exists(file), expected, file);
    if (expected) await assertShortcut(file, executable);
  }
}

await fs.mkdir(project, { recursive: true });
await fs.writeFile(path.join(project, "package.json"), JSON.stringify({
  name: fixture.packageName, version: "0.0.0", description: "安装选项验收",
  author: "DBForester contributors", main: "main.cjs",
}));
await fs.writeFile(path.join(project, "main.cjs"), `
const { app } = require("electron");
const fs = require("node:fs");
const home = ${JSON.stringify(fixture.profile)};
fs.mkdirSync(home, { recursive: true });
app.setPath("userData", home);
fs.appendFileSync(${JSON.stringify(launched)}, JSON.stringify({ argv: process.argv, time: new Date().toISOString() }) + "\\n");
app.quit();
`);
process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
for (const key of ["CSC_LINK", "WIN_CSC_LINK", "CSC_KEY_PASSWORD", "WIN_CSC_KEY_PASSWORD"]) delete process.env[key];
let installer = "";
let failed = false;
try {
  const files = await buildDesktop({ projectDir: project, publish: "never", targets: Platform.WINDOWS.createTarget("nsis", Arch.x64), config: {
    appId: "org.dbforester.installer-check." + fixture.id, productName, executableName: productName,
    icon: windowsAppIcon, directories: { output: path.join(directory, "package") },
    electronVersion: JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).devDependencies.electron,
    electronDist: path.join(root, "node_modules/electron/dist"), npmRebuild: false, nodeGypRebuild: false,
    files: ["main.cjs", "package.json"], win: { target: ["nsis"] },
    nsis: { ...windowsInstallerOptions(), shortcutName, artifactName: "Installer-Options-Check.exe" },
  } });
  installer = files.find(file => file.endsWith(".exe"))!;
  assert.ok(installer);
  const metadata = { profile: fixture.profile, cache: fixture.cache, directory, installer, installDirectory, executable, desktop, startMenu, launched,
    sha256: createHash("sha256").update(await fs.readFile(installer)).digest("hex"),
    productionInstaller: false, isolation: "独立产品标识、快捷方式名称、安装和数据目录；不是干净操作系统" };
  await fs.writeFile(path.join(directory, "fixture.json"), JSON.stringify(metadata, null, 2));
  await fs.writeFile(path.join(root, "artifacts/desktop/installer-options-latest.json"), JSON.stringify(metadata, null, 2));
  const install = (...args: string[]) => run(installer, ["/S", "/currentuser", ...args, "/D=" + installDirectory]);
  const uninstall = (...args: string[]) => run(path.join(installDirectory, "Uninstall " + productName + ".exe"),
    ["/S", "/currentuser", ...args, "_?=" + installDirectory]);

  await check("首次静默安装：两类快捷方式且不自动运行", async () => {
    await install(); await fs.access(executable); await shortcuts(true, true);
    assert.equal(await exists(launched), false);
  });
  await check("安装和卸载均拦截清理参数，不透传给旧版本", async () => {
    for (const flags of [["--delete-app-data"], ["--updated", "/KEEP_APP_DATA", "--delete-app-data"]]) {
      await run(installer, ["/S", "/currentuser", ...flags, "/D=" + installDirectory], 87);
      await run(path.join(installDirectory, "Uninstall " + productName + ".exe"),
        ["/S", "/currentuser", ...flags, "_?=" + installDirectory], 87);
      await fs.access(executable);
      await fixture.verifyBoth();
    }
  });
  await check("安装目录不得与用户资料或更新缓存重叠", async () => {
    for (const location of [fixture.profile, path.join(fixture.cache, "nested")]) {
      await run(installer, ["/S", "/currentuser", "/D=" + location], 87);
      await fs.access(executable);
    }
  });
  await check("覆盖安装保留手动删除的桌面快捷方式", async () => {
    await fs.unlink(desktop); await install(); await shortcuts(true, false);
  });
  await check("覆盖安装保留两个快捷方式都不存在的状态", async () => {
    await fs.unlink(startMenu); await install(); await shortcuts(false, false);
  });
  await check("升级参数保留快捷方式选择且不自动运行", async () => {
    await install("--updated"); await shortcuts(false, false);
    assert.equal(await exists(launched), false);
  });
  await check("无快捷方式时显式运行仍启动一次", async () => {
    await install("--force-run");
    const deadline = Date.now() + 15000;
    while (!await exists(launched) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await fs.readFile(launched, "utf8")).trim().split("\n").length, 1);
    await shortcuts(false, false);
  });
  await check("静默卸载保留用户资料和更新缓存", async () => {
    await uninstall(); assert.equal(await exists(executable), false); await shortcuts(false, false);
  });
  await check("首次静默安装支持禁止桌面快捷方式", async () => {
    await install("--no-desktop-shortcut"); await shortcuts(true, false); await uninstall();
  });
  await check("卸载清理两类快捷方式", async () => {
    await install(); await shortcuts(true, true); await uninstall(); await shortcuts(false, false);
  });
  // Leave the package, but no installed fixture, for interactive acceptance.
} catch (error) { failed = true; console.error(error); }
finally {
  if (await exists(executable)) {
    await run(path.join(installDirectory, "Uninstall " + productName + ".exe"),
      ["/S", "/currentuser", "_?=" + installDirectory]).catch(error => { failed = true; console.error(error); });
  }
  await fixture.dispose().catch(error => { failed = true; console.error(error); });
  await fs.writeFile(path.join(directory, "results.json"), JSON.stringify({ status: failed ? "failed" : "passed", installer, records }, null, 2));
  console.log("安装选项验收记录：" + directory);
}
// electron-builder installs process exit handlers; preserve a failed check's exit status.
if (failed) process.exit(1);
