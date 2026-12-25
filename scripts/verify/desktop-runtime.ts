import path from "node:path";
import fs from "node:fs/promises";
import { once } from "node:events";
import type { ChildProcess } from "node:child_process";
import { _electron, type ConsoleMessage, type ElectronApplication, type Page, type Browser } from "playwright";
import semver from "semver";

type ExitMode = "normal" | "crash-main" | "after-service-crash";
type ExitRecord = { mode: ExitMode; stages: { phase: string; milliseconds: number }[] };

export function simulatedUpdateVersion(current: string) {
  // A prerelease advances to its stable version, a stable release to its next patch.
  const next = semver.inc(current, "patch");
  if (!next || !semver.valid(next) || !semver.gt(next, current)) {
    throw new Error("无法为桌面验收生成更高的稳定版本：" + current);
  }
  return next;
}

// Runs in the test renderer, including when the installer launches a new process
// outside Playwright's control. Only confirm the live, visible quit dialog.
export async function confirmVisibleExit() {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const button = document.querySelector<HTMLButtonElement>('.desktop-exit button[aria-label="退出应用"]');
    if (button && !button.disabled && button.getClientRects().length && button.checkVisibility()) {
      button.click();
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export class DesktopRuntime {
  application?: ElectronApplication;
  page?: Page;
  url = "";
  mainPid = 0;
  launched?: ChildProcess;
  readonly exits: ExitRecord[] = [];
  constructor(readonly home: string, readonly executable: string, readonly launchArguments: string[] = []) {}
  async start() {
    await fs.mkdir(this.home, { recursive: true });
    const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    delete environment.ELECTRON_RUN_AS_NODE;
    environment.DBFORESTER_DESKTOP_HOME = this.home;
    this.application = await _electron.launch({ executablePath: this.executable,
      args: this.launchArguments, env: environment,
      timeout: 60000 });
    this.launched = this.application.process();
    this.mainPid = await this.application.evaluate(() => process.pid);
    this.page = await this.application.firstWindow();
    await this.page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 60000 });
    this.url = new URL(this.page.url()).origin;
    await this.page.waitForLoadState("domcontentloaded");
    return this.page;
  }
  async preferTray() {
    if(process.platform!=='win32')return;
    await this.page!.evaluate(async()=>{
      const bridge=(window as unknown as {dbForesterDesktop:import('../../src/shared/desktop.js').DesktopBridge}).dbForesterDesktop;
      await bridge.runCommand('closeTray');
      if((await bridge.getState()).closeBehavior!=='tray')throw new Error('未能设置收起到托盘');
    });
  }
  async close(mode: ExitMode = "normal") {
    if (!this.application) return;
    const child = this.launched!;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const started = performance.now();
    const record: ExitRecord = { mode, stages: [] };
    this.exits.push(record);
    const mark = (phase: string) => record.stages.push({ phase, milliseconds: Math.round(performance.now() - started) });
    const observe = (message: ConsoleMessage) => {
      if (message.text().startsWith("verify:exit:")) mark(message.text().slice("verify:exit:".length));
    };
    this.application.on("console", observe);
    const exited = once(child, "exit");
    const timer = setTimeout(() => {
      mark("timeout");
      // Playwright wraps Windows launches in cmd.exe. Target only this Electron main process.
      try { process.kill(this.mainPid, "SIGKILL"); } catch { /* already exited */ }
    }, 40000);
    try {
      if (mode === "crash-main") process.kill(this.mainPid, "SIGKILL");
      else {
        await this.application.evaluate(({ app, dialog, session }) => {
          const { service, exitDialog } = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json")("./dist/desktop/desktop/main.js");
          // Record stages only, never request bodies, draft contents or credentials.
          exitDialog.on("state", () => console.log("verify:exit:" + (exitDialog.state.request?.phase ?? "cleared")));
          const cookies = session.fromPartition("persist:workspace").cookies;
          const flush = cookies.flushStore.bind(cookies);
          cookies.flushStore = () => { console.log("verify:exit:prepare"); return flush(); };
          const stop = service.stop.bind(service);
          service.stop = () => { console.log("verify:exit:service-stop"); return stop(); };
          service.child.once("exit", (code: number | null, signal: string | null) =>
            console.log("verify:exit:service-exit-" + (signal ?? code)));
          app.once("quit", () => console.log("verify:exit:main-quit"));
          // Native errors block the main process. Record a failure instead of waiting for dismissal.
          dialog.showErrorBox = () => console.log("verify:exit:error-box");
          dialog.showMessageBox = async () => {
            console.log("verify:exit:native-confirm");
            return { response: 1, checkboxChecked: false };
          };
          app.quit();
        }).catch(() => mark("quit-request-failed"));
        void this.confirmExit();
      }
      const [code, signal] = await exited;
      mark("launcher-exit-" + (signal ?? code));
    } finally {
      clearTimeout(timer);
      this.application.off("console", observe);
    }
    const phases = record.stages.map(stage => stage.phase);
    if (phases.includes("timeout") || (mode !== "crash-main" && !phases.includes("launcher-exit-0")) ||
        (mode === "normal" && (!phases.includes("service-exit-0") || phases.includes("error-box")))) {
      throw new Error("桌面退出异常 " + JSON.stringify(record));
    }
    const end = Date.now() + 35000;
    while (Date.now() < end) {
      const alive = await fetch(this.url + "/health", { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false);
      if (!alive) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error("桌面退出后本机服务仍在运行。");
  }
  async promptPage(name: string | RegExp, timeout = 10000): Promise<Page> {
    const main = this.page!;
    if (process.platform !== 'win32') return main;
    const end = Date.now() + timeout;
    while (!main.isClosed() && Date.now() < end) {
      const page = this.application!.windows().find(page => page !== main && !page.isClosed() && page.url().startsWith('file:'));
      if (page && await page.getByRole('dialog', { name, exact: true }).isVisible().catch(() => false)) return page;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error('未找到独立确认窗口 ' + String(name));
  }
  async dismissPrompt(page: Page, name: string) {
    const prompt = page.getByRole('dialog').filter({ has: page.getByRole('button', { name, exact: true }) }).last();
    await prompt.getByRole('button', { name, exact: true }).click().catch(error => {
      if (!page.isClosed()) throw error;
    });
    if (page === this.page) await prompt.waitFor({ state: 'hidden' });
    else if (!page.isClosed()) await page.waitForEvent('close', { timeout: 5000 });
  }
  private async confirmExit() {
    if (!this.page || this.page.isClosed()) return;
    // Chromium may close the page before the last click has returned.
    try {
      const page = await this.promptPage('退出 DBForester？', 20000);
      await page.evaluate(confirmVisibleExit);
    } catch { /* a clean exit without a prompt also closes the workspace */ }
  }
  async crashService() {
    await this.application!.evaluate(async ({ app, dialog }) => {
      const { service } = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json")("./dist/desktop/desktop/main.js");
      dialog.showErrorBox = () => {};
      process.kill(service.processId, "SIGKILL");
    });
    await this.close("after-service-crash");
  }
  async memory() {
    return this.application!.evaluate(async ({ app }) => {
      const { service } = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json")("./dist/desktop/desktop/main.js");
      const activity = await service.activity();
      return { serviceRss: activity.rssBytes as number,
        electronWorkingSet: app.getAppMetrics().reduce((sum, value) => sum + value.memory.workingSetSize * 1024, 0) };
    });
  }
  async withUnavailableTools(action: () => Promise<void>) {
    const resources = await this.application!.evaluate(() => process.resourcesPath);
    const directory = await fs.realpath(path.join(resources, "database-tools"));
    const workspace = await fs.realpath(path.resolve("."));
    const permitted = ["artifacts", "out"].some(name => directory.startsWith(path.join(workspace, name) + path.sep));
    if (!permitted) throw new Error("工具缺失验收只允许操作当前工作区的测试安装产物。");
    const source = path.join(directory, "bin"), moved = path.join(directory, "bin-unavailable");
    await fs.rename(source, moved);
    try { await action(); } finally { await fs.rename(moved, source); }
  }
  async download(action: () => Promise<unknown>, destination: string) {
    // Keep this callback as JavaScript: tsx's named-function helpers cannot cross the process boundary.
    const listen = new Function("electron", "target", `
      const workspace = electron.BrowserWindow.getAllWindows()[0].webContents.session;
      const state = { result: "pending", cancel: () => {} };
      const receive = (_event, item) => {
        item.setSavePath(target);
        item.once("done", (_done, result) => { state.result = result; });
      };
      workspace.once("will-download", receive);
      state.cancel = () => { workspace.removeListener("will-download", receive); };
      return state;
    `) as (electron: typeof import("electron"), target: string) => { result: string; cancel: () => void };
    const handle = await this.application!.evaluateHandle(listen, destination);
    try {
      await action();
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        const result = await handle.evaluate(value => value.result);
        if (result === "completed") return;
        if (result !== "pending") throw new Error("Electron 下载未完成：" + result);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("Electron 下载超时。");
    } finally { await handle.evaluate(value => value.cancel()); await handle.dispose(); }
  }
  // Auxiliary test windows exercise independent accounts; the product keeps one window.
  browser(): Pick<Browser, "newPage" | "close"> {
    return {
      newPage: async () => {
        const next = this.application!.waitForEvent("window");
        await this.application!.evaluate(({ BrowserWindow }) => {
          const window = new BrowserWindow({ show: false, width: 1440, height: 1000,
            webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true,
              partition: "acceptance-" + Date.now() + "-" + Math.random() } });
          void window.loadURL("about:blank");
        });
        return next;
      },
      close: async () => {},
    };
  }
}
