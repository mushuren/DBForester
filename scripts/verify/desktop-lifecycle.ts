import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import Database from "better-sqlite3";
import { DesktopRuntime } from "./desktop-runtime.js";
import { Service, Fixtures, HttpClient, directories, root, createConnection, until, delay, port } from "./harness.js";

const directory = path.join(root, "artifacts/desktop", "生命周期 " + Date.now());
const executable = path.resolve(process.env.DESKTOP_EXECUTABLE ?? "out/desktop/win32-x64/win-unpacked/DBForester.exe");
const runtime = new DesktopRuntime(path.join(directory, "桌面 数据"), executable);
const binaries = await directories();
const fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo);
const webPort = await port();
const web = new Service(path.join(directory, "web"), binaries.tools, webPort, "web");
const password = randomBytes(20).toString("hex");
const records: { name: string; status: string; milliseconds: number; error?: string }[] = [];
let http: HttpClient;
async function check(name: string, action: () => Promise<void>) {
  const start = performance.now();
  try { await action(); records.push({ name, status: "passed", milliseconds: performance.now() - start }); console.log("PASS " + name); }
  catch (error) { records.push({ name, status: "failed", milliseconds: performance.now() - start, error: String(error) }); throw error; }
}
async function login() {
  const page = runtime.page!;
  await page.reload();
  await page.getByRole("heading", { name: "登录管理工作台" }).waitFor();
  await page.getByLabel("用户名", { exact: true }).fill("desktop-owner");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("button", { name: "desktop-owner", exact: false }).waitFor();
}
async function reconnect() {
  http = new HttpClient(runtime.url);
  await http.call("POST", "/api/auth/login", { username: "desktop-owner", password });
}
try {
  const mongo = await fixtures.standalone();
  await web.start();
  const webHttp = new HttpClient(web.url);
  await web.setup(webHttp);
  const webId = await createConnection(webHttp, mongo.uri, "仅 Web 的连接");
  await runtime.start();
  await check("BUG-024 未发送请求的预连接不能阻塞桌面正常退出", async () => {
    await runtime.page!.waitForLoadState("networkidle");
    const socket = net.connect(Number(new URL(runtime.url).port), "127.0.0.1");
    try {
      await once(socket, "connect");
      assert((await fetch(runtime.url + "/health")).ok);
      assert.equal(socket.bytesWritten, 0);
      const start = performance.now();
      await runtime.close();
      assert(performance.now() - start < 5000, "预连接场景退出超过 5 秒");
      assert(socket.destroyed);
    } finally { socket.destroy(); }
    await runtime.start();
  });
  const instance = JSON.parse(await fs.readFile(path.join(runtime.home, "data/instance.json"), "utf8"));
  http = new HttpClient(runtime.url);
  await http.call("POST", "/api/auth/setup", { username: "desktop-owner", password, setup_token: instance.bootstrapToken });
  const cid = await createConnection(http, mongo.uri, "桌面连接");
  await login();
  await check("Web 与桌面并行，端口、账号和连接独立", async () => {
    assert.notEqual(new URL(runtime.url).port, "9100");
    assert.notEqual(new URL(runtime.url).port, String(webPort));
    assert.equal((await webHttp.call("GET", "/api/connections")).connections[0].id, webId);
    assert.equal((await http.call("GET", "/api/connections")).connections[0].id, cid);
    await http.call("POST", `/api/connections/${webId}/test`, {}, 404);
    await webHttp.call("POST", `/api/connections/${cid}/test`, {}, 404);
    await webHttp.call("POST", "/api/auth/login", { username: "desktop-owner", password }, 401);
  });
  await check("收起到托盘后重复启动只恢复已有窗口与服务", async () => {
    await runtime.preferTray();
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await until(() => runtime.application!.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()));
    const environment: NodeJS.ProcessEnv = { ...process.env, DBFORESTER_DESKTOP_HOME: runtime.home };
    delete environment.ELECTRON_RUN_AS_NODE;
    const duplicate = spawn(executable, [], { env: environment, windowsHide: true, shell: false, stdio: "ignore" });
    const timer = setTimeout(() => duplicate.kill("SIGKILL"), 15000);
    try { assert.equal((await once(duplicate, "exit"))[0], 0); } finally { clearTimeout(timer); }
    await until(() => runtime.application!.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return window.isVisible() && !window.isMinimized();
    }));
    assert.equal(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    assert((await fetch(runtime.url + "/health")).ok);
  });
  const base = `/api/connections/${cid}`;
  await check("活动任务在收起到托盘后继续，取消退出保留任务，确认退出清理", async () => {
    const task = await http.call("POST", base + "/jobs", { tool: "mongostat", options: { rowcount: 100, interval: 1 } });
    const running = await until(async () => { const value = (await http.call("GET", base + "/jobs/" + task.id)).job; return value.process_id ? value : false; });
    await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await until(() => runtime.application!.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()));
    await delay(500);
    assert.equal((await http.call("GET", base + "/jobs/" + task.id)).job.state, "running");
    await runtime.application!.evaluate(({ app }) => app.quit());
    const prompt = await runtime.promptPage('退出 DBForester？');
    const exit = prompt.getByRole('dialog', { name: '退出 DBForester？', exact: true });
    await exit.getByText('1 个运行任务将停止', { exact: true }).waitFor();
    assert.equal(await exit.locator('.pending-edits-list').count(),0);
    await until(() => exit.getByRole('button', { name: '继续使用' }).evaluate(element => document.activeElement === element));
    await runtime.dismissPrompt(prompt, '继续使用');
    assert.equal((await http.call("GET", base + "/jobs/" + task.id)).job.state, "running");
    assert(await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
    assert((await fetch(runtime.url + "/health")).ok);
    await runtime.close();
    await until(async () => { try { process.kill(running.process_id, 0); return false; } catch { return true; } });
    await runtime.start(); await reconnect();
    assert.equal((await http.call("GET", base + "/jobs/" + task.id)).job.state, "cancelled");
  });
  await check("主进程意外终止后服务退出，重新打开恢复登录", async () => {
    await runtime.close("crash-main");
    await runtime.start(); await reconnect();
    await runtime.page!.getByRole("button", { name: "desktop-owner", exact: false }).waitFor();
    await http.call("POST", base + "/test", {});
  });
  await check("缺少内置工具仍能启动并查询 MongoDB", async () => {
    await runtime.withUnavailableTools(async () => {
      await runtime.close(); await runtime.start(); await reconnect();
      const tools = (await http.call("GET", "/api/tools?refresh=true")).tools;
      assert.equal(tools.filter((tool: any) => tool.available).length, 0);
      await http.call("POST", base + "/test", {});
    });
    assert.equal((await http.call("GET", "/api/tools?refresh=true")).tools.filter((tool: any) => tool.available).length, 8);
  });
  await check("完整重启不延长会话，过期登录不能恢复", async () => {
    await runtime.close();
    const file = path.join(runtime.home, "data/dbforester.sqlite3");
    let db = new Database(file);
    const before = db.prepare("SELECT token_hash,expires_at FROM sessions ORDER BY token_hash").all(); db.close();
    await runtime.start();
    await runtime.page!.getByRole("button", { name: "desktop-owner", exact: false }).waitFor();
    await runtime.close();
    db = new Database(file);
    assert.deepEqual(db.prepare("SELECT token_hash,expires_at FROM sessions ORDER BY token_hash").all(), before);
    db.prepare("UPDATE sessions SET expires_at=?").run(Date.now() / 1000 - 1); db.close();
    await runtime.start();
    await runtime.page!.getByRole("heading", { name: "登录管理工作台" }).waitFor();
    await login(); await reconnect();
  });
  await check("桌面重置不影响 Web 账号、连接及目标 MongoDB", async () => {
    await runtime.page!.waitForLoadState("networkidle");
    const challenge = await http.call("GET", "/api/auth/reset-challenge");
    await http.call("POST", "/api/auth/reset", { challenge: challenge.challenge, confirmation: "RESET DBForester" });
    assert.equal((await http.call("GET", "/api/auth/status")).initialized, false);
    assert.equal((await webHttp.call("GET", "/api/connections")).connections[0].id, webId);
    await webHttp.call("POST", `/api/connections/${webId}/test`, {});
    assert.equal((await mongo.client.db("admin").command({ ping: 1 })).ok, 1);
  });
} catch (error) { process.exitCode = 1; console.error(error); }
finally {
  await runtime.close().catch(error => { process.exitCode = 1; console.error(error); });
  await web.close(); await fixtures.close();
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "passed", executable, records, exits: runtime.exits }, null, 2));
  console.log("生命周期验收记录：" + directory);
}
