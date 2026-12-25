import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DesktopRuntime } from "./desktop-runtime.js";
import { directories, Fixtures, HttpClient, createConnection, terminal, root, until } from "./harness.js";

const directory = process.env.DESKTOP_ACCEPTANCE_DIRECTORY ?? path.join(root, "artifacts/desktop", "使用流程 " + Date.now());
await fs.mkdir(directory, { recursive: true });
const executable = path.resolve(process.env.DESKTOP_EXECUTABLE ?? "out/desktop/win32-x64/win-unpacked/DBForester.exe");
const runtime = new DesktopRuntime(path.join(directory, "用户 数据"), executable);
const binaries = await directories();
const fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo);
const password = randomBytes(20).toString("hex");
const records: { name: string; status: string; milliseconds: number; error?: string }[] = [];
const errors: string[] = [];
async function check(name: string, action: () => Promise<void>) {
  const start = performance.now();
  try {
    await action();
    records.push({ name, status: "passed", milliseconds: performance.now() - start });
    console.log("PASS " + name);
  } catch (error) {
    records.push({ name, status: "failed", milliseconds: performance.now() - start, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
try {
  const mongo = await fixtures.standalone();
  await check("打包应用首启与窗口内首次管理员设置", async () => {
    const p = await runtime.start();
    p.on("pageerror", e => errors.push(e.message));
    await p.getByRole("heading", { name: "创建管理员", exact: true }).waitFor();
    await p.getByLabel("用户名", { exact: true }).fill("desktop-admin");
    await p.getByLabel("密码", { exact: true }).fill(password);
    await p.getByLabel("确认密码", { exact: true }).fill(password);
    await p.getByRole("button", { name: "创建管理员并登录" }).click();
    await p.getByRole("menuitem", { name: "连接管理", exact: false }).waitFor();
    assert(!p.url().includes("setup_token"));
    await p.screenshot({ path: path.join(directory, "首次设置.png") });
  });
  let http = new HttpClient(runtime.url);
  await http.call("POST", "/api/auth/login", { username: "desktop-admin", password });
  const cid = await createConnection(http, mongo.uri, "桌面验收连接");
  await check("SQLite 与加密连接持久化、MongoDB 连通性", async () => {
    await http.call("POST", `/api/connections/${cid}/test`, {});
    await runtime.page!.reload();
    await runtime.page!.getByRole("menuitem", { name: "连接管理", exact: false }).click();
    await runtime.page!.getByRole("row").filter({ hasText: "桌面验收连接" }).waitFor();
    const stored = await fs.readFile(path.join(runtime.home, "data/dbforester.sqlite3"));
    assert(!stored.includes(Buffer.from(mongo.uri)));
  });
  await check("内置官方工具检测与真实 worker 导入导出", async () => {
    const file = await http.upload(cid, "输入.json", Buffer.from('{"_id":1,"name":"桌面导入"}\n'));
    const submit = async (spec: object) => {
      const result = await http.call("POST", `/api/connections/${cid}/jobs`, spec);
      return terminal(http, cid, (result.job ?? result).id);
    };
    const imported = await submit({ tool: "mongoimport", database: "desktop_verify", collection: "documents", input_file_id: file.id, options: {} });
    assert.equal(imported.state, "succeeded", imported.error);
    assert.equal(await mongo.client.db("desktop_verify").collection("documents").countDocuments(), 1);
    const exported = await submit({ tool: "mongoexport", database: "desktop_verify", collection: "documents", options: {} });
    assert.equal(exported.state, "succeeded", exported.error);
    assert(exported.artifacts.length > 0);
  });
  await check("点击关闭隐藏窗口并从系统托盘恢复", async () => {
    assert(await runtime.application!.evaluate(({ app }) => {
      const { tray } = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json")("./dist/desktop/desktop/main.js");
      return tray && !tray.isDestroyed();
    }));
    if (process.platform==='win32') {
      const page=runtime.page!;
      await page.getByRole('menubar').getByRole('menuitem',{name:'应用',exact:true}).click();
      await page.getByText('显示窗口',{exact:true}).hover();
      await page.getByText('关闭窗口时',{exact:true}).hover();
      await page.getByText('收起到系统托盘',{exact:true}).click();
      await until(async()=>page.evaluate(async()=>{
        const bridge=(window as unknown as {dbForesterDesktop:import('../../src/shared/desktop.js').DesktopBridge}).dbForesterDesktop;
        return (await bridge.getState()).closeBehavior==='tray';
      }));
    }
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await until(async () => runtime.application!.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()));
    assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), false);
    assert((await fetch(runtime.url + "/health")).ok);
    await runtime.application!.evaluate(({ app }) => {
      const { tray } = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json")("./dist/desktop/desktop/main.js");
      tray.emit("double-click");
    });
    await until(() => runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
    await runtime.page!.getByRole("row").filter({ hasText: "桌面验收连接" }).waitFor();
  });
  await check("整个应用退出、动态端口重启与有效登录恢复", async () => {
    await runtime.close();
    const p = await runtime.start();
    await p.getByRole("button", { name: "desktop-admin", exact: false }).waitFor();
    await p.getByRole("menuitem", { name: "连接管理", exact: false }).click();
    await p.getByRole("row").filter({ hasText: "桌面验收连接" }).waitFor();
    http = new HttpClient(runtime.url);
    await http.call("POST", "/api/auth/login", { username: "desktop-admin", password });
    await http.call("POST", `/api/connections/${cid}/test`, {});
  });
  await check("退出登录后重新打开仍需登录", async () => {
    const p = runtime.page!;
    await p.getByRole("button", { name: "desktop-admin", exact: false }).click();
    await p.getByRole("menuitem", { name: "退出登录", exact: false }).click();
    await p.getByRole("heading", { name: "登录管理工作台" }).waitFor();
    await runtime.close();
    await runtime.start();
    await runtime.page!.getByRole("heading", { name: "登录管理工作台" }).waitFor();
  });
  assert.deepEqual(errors, []);
} catch (error) {
  process.exitCode = 1;
  console.error(error);
  await runtime.page?.screenshot({ path: path.join(directory, "failure.png") }).catch(() => {});
} finally {
  await runtime.close().catch(error => { process.exitCode = 1; console.error(error); });
  await fixtures.close();
  await fs.writeFile(path.join(directory, "results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "passed", executable,
    environment: `${process.platform}-${process.arch}`, records, errors }, null, 2));
  console.log("验收记录：" + directory);
}
