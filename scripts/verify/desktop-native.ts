import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { DesktopRuntime } from "./desktop-runtime.js";
import { BrowserJourney } from "./browser-journey.js";
import { Fixtures, HttpClient, directories, createConnection, root, until } from "./harness.js";

const installed = JSON.parse(await fs.readFile(path.join(root, "artifacts/desktop/installed.json"), "utf8"));
const directory = path.join(root, "artifacts/desktop", "原生交互 " + Date.now());
const runtime = new DesktopRuntime(path.join(directory, "用户 数据"), installed.executable);
const fixtures = new Fixtures(path.join(directory, "mongo"), (await directories()).mongo);
const input = path.join(directory, "原生 上传.txt"), output = path.join(directory, "原生 保存.txt");
const bytes = Buffer.from("DBForester 原生文件往返\n".repeat(4096));
const records: { name: string; time: string; details?: unknown }[] = [];
const record = (name: string, details?: unknown) => { records.push({ name, time: new Date().toISOString(), details }); console.log("PASS " + name); };
let taskId = "", workerPid = 0;
let savedMtime = 0;
const inputLines = createInterface({ input: process.stdin });
try {
  const mongo = await fixtures.standalone();
  await mongo.client.db("native_files").collection("records").insertOne({ test: "native" });
  const page = await runtime.start();
  const password = randomBytes(20).toString("hex");
  await page.getByLabel("用户名", { exact: true }).fill("native-admin");
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "创建管理员并登录" }).click();
  await page.getByRole("menuitem", { name: "连接管理", exact: false }).waitFor();
  const http = new HttpClient(runtime.url);
  await http.call("POST", "/api/auth/login", { username: "native-admin", password });
  const cid = await createConnection(http, mongo.uri, "原生交互验收");
  await page.reload();
  const ui = new BrowserJourney(runtime.browser(), page, runtime.url, mongo.client, mongo.client,
    { folder: directory, standalone: mongo.uri, replica: mongo.uri });
  await ui.selectResource("resource-database", "native_files");
  await ui.nav("GridFS 文件", "gridfs");
  await runtime.application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setTitle("DBForester · 原生交互验收"));
  await fs.writeFile(input, bytes);
  await fs.writeFile(path.join(root, "artifacts/desktop/native-context.json"), JSON.stringify({ directory, input, output, executable: runtime.executable }, null, 2));
  console.log("READY " + directory);
  // A human or Windows UI agent operates the native dialogs; commands only verify outcomes.
  for await (const line of inputLines) {
    if (line === "uploaded") {
      assert.equal(await mongo.client.db("native_files").collection("fs.files").countDocuments({ filename: path.basename(input) }), 1);
      record("原生打开对话框选择中文及空格路径并上传");
    } else if (line === "downloaded" || line === "overwritten") {
      assert.deepEqual(await fs.readFile(output), bytes);
      savedMtime = (await fs.stat(output)).mtimeMs;
      record(line === "downloaded" ? "原生保存对话框文件逐字节核对" : "原生覆盖确认后文件逐字节核对", { sha256: createHash("sha256").update(bytes).digest("hex") });
    } else if (line === "cancelled") {
      assert.equal((await fs.stat(output)).mtimeMs, savedMtime);
      record("取消原生保存未改写已保存文件");
    } else if (line === "start-task") {
      const task = await http.call("POST", `/api/connections/${cid}/jobs`, { tool: "mongostat", options: { rowcount: 1000, interval: 1 } });
      taskId = task.id;
      workerPid = (await until(async () => { const value = (await http.call("GET", `/api/connections/${cid}/jobs/${taskId}`)).job; return value.process_id ? value : false; })).process_id;
      console.log("TASK READY");
    } else if (line === "running") {
      assert.equal((await http.call("GET", `/api/connections/${cid}/jobs/${taskId}`)).job.state, "running");
      record("原生关闭与恢复、取消退出后任务继续运行");
    } else if (line === "finish") {
      await until(async () => runtime.launched!.exitCode !== null);
      await until(async () => !await fetch(runtime.url + "/health").then(r => r.ok, () => false));
      if (workerPid) await until(async () => { try { process.kill(workerPid, 0); return false; } catch { return true; } });
      record("原生确认退出后服务与工具进程退出");
      break;
    } else console.log("Commands: uploaded, downloaded, overwritten, cancelled, start-task, running, finish");
    await fs.writeFile(path.join(directory, "native-results.json"), JSON.stringify({ executable: runtime.executable, records }, null, 2));
  }
  assert(records.some(value => value.name === "原生确认退出后服务与工具进程退出"), "必须通过原生确认退出完成验收。");
} catch (error) { process.exitCode = 1; console.error(error); }
finally {
  inputLines.close(); process.stdin.pause();
  await runtime.close().catch(error => { process.exitCode = 1; console.error(error); });
  await fixtures.close();
  await fs.writeFile(path.join(directory, "native-results.json"), JSON.stringify({ status: process.exitCode ? "failed" : "completed", executable: runtime.executable, records }, null, 2));
}
