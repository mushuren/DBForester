import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DesktopRuntime } from "./desktop-runtime.js";
import { HttpClient, root } from "./harness.js";
import { checkToolsSource, resource, target as platformTarget, toolNames } from "../desktop/resources.js";
const target = platformTarget();
const spec = resource(target);
const { version } = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const directory = path.join(root, "artifacts/desktop", "platform-" + target + "-" + spec.format + "-" + Date.now());
const runtime = new DesktopRuntime(directory, process.env.DESKTOP_EXECUTABLE ?? spec.executable);
const password = randomBytes(20).toString("hex");
const records: string[] = [];
try {
  const page = await runtime.start();
  assert.equal(await runtime.application!.evaluate(() => process.platform + "-" + process.arch), target);
  assert.equal(await runtime.application!.evaluate(({ app }) => app.getVersion()), version);
  const resources = await runtime.application!.evaluate(() => process.resourcesPath);
  checkToolsSource(spec, JSON.parse(await fs.readFile(path.join(resources, "database-tools/source.json"), "utf8")));
  await assert.rejects(fs.access(path.join(resources, "default_app.asar")), { code: "ENOENT" });
  const nativeDir = path.join(resources, "app.asar.unpacked/node_modules/better-sqlite3/prebuilds");
  assert.deepEqual((await fs.readdir(nativeDir)).filter(file => file.endsWith(".node")), [spec.binding]);
  for (const name of ["LICENSE.txt", "NOTICE.txt", "THIRD-PARTY-NOTICES.txt"]) {
    const expected = await fs.readFile(path.join(root, "dist/web/licenses", name));
    const installed = await fs.readFile(path.join(resources, "licenses", name));
    assert(expected.length > 0 && expected.equals(installed), name);
  }
  for (const name of ["LICENSE.md", "THIRD-PARTY-NOTICES"]) {
    assert((await fs.stat(path.join(resources, "database-tools", name))).size > 0, name);
  }
  records.push("分发许可文件、平台原生模块和桌面资源");
  await page.getByRole("heading", { name: "创建管理员", exact: true }).waitFor();
  await page.getByLabel("用户名", { exact: true }).fill("platform-admin");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "创建管理员并登录" }).click();
  await page.getByRole("menuitem", { name: "连接管理", exact: false }).waitFor();
  records.push("窗口首启、SQLite 与管理员设置");
  const http = new HttpClient(runtime.url);
  await http.call("POST", "/api/auth/login", { username: "platform-admin", password });
  const status = await http.call("GET", "/api/tools");
  assert.deepEqual(status.tools.map((tool: { name: string }) => tool.name).sort(), [...toolNames].sort());
  for (const tool of status.tools) {
    assert(tool.available, tool.name + " " + tool.unavailable_reason);
    assert.equal(tool.installed_version, spec.release, tool.name);
  }
  records.push("八种随包工具实际执行");
  await runtime.close();
  await runtime.start();
  await runtime.page!.getByRole("button", { name: "platform-admin", exact: false }).waitFor();
  records.push("完整退出重启和登录持久化");
} catch (error) { process.exitCode = 1; console.error(error); }
finally {
  await runtime.close().catch(error => { process.exitCode = 1; console.error(error); });
  await fs.writeFile(path.join(directory, "platform-results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "passed", target, format: spec.format, version,
    toolsArchive: spec.name, executable: runtime.executable, records, scope: "打包程序基础自动化；不替代安装和完整业务验收" }, null, 2));
}
