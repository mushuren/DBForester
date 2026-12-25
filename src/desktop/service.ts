import { fork, spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { Settings } from "../core/config.js";
import type { ServiceMessage, ServiceActivity } from "../shared/service-control.js";

export class DesktopService {
  private child?: ChildProcess;
  private exited?: Promise<void>;
  private stopping?: Promise<void>;
  private sequence = 0;
  private pending = new Map<number, (value: ServiceActivity) => void>();
  url = "";
  onFailure?: (message: string) => void;
  get processId() { return this.child?.pid; }

  async start(settings: Settings) {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    delete env.NODE_OPTIONS;
    const child = this.child = fork(path.join(settings.root, "dist/server/server/managed.js"), [], {
      execPath: process.execPath, execArgv: [], env, silent: true,
      windowsHide: true, cwd: settings.dataDir,
    });
    this.exited = new Promise(resolve => child.once("exit", () => resolve()));
    // Never forward connection credentials or the first-admin token to a log.
    child.stdout?.resume();
    child.stderr?.resume();
    return new Promise<{ url: string; setupToken?: string }>((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => reject(new Error("本机服务启动超时。")), 45000);
      child.on("error", () => { clearTimeout(timer); reject(new Error("无法启动本机服务。")); });
      child.on("exit", () => {
        clearTimeout(timer);
        if (!ready) reject(new Error("本机服务在就绪前退出。"));
        else if (!this.stopping) this.onFailure?.("本机服务已停止，请退出应用后重新打开。正在执行的写入请在重启后核对结果。");
      });
      child.on("message", (message: ServiceMessage) => {
        if (message?.type === "ready") {
          ready = true;
          clearTimeout(timer);
          this.url = message.url;
          resolve(message);
        } else if (message?.type === "failed") {
          clearTimeout(timer);
          reject(new Error(message.message));
        } else if (message?.type === "activity") {
          this.pending.get(message.id)?.(message);
          this.pending.delete(message.id);
        }
      });
      child.send({ type: "start", settings });
    });
  }

  async activity(): Promise<ServiceActivity> {
    if (!this.child?.connected) throw new Error("本机服务已停止，无法确认当前状态。");
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("无法确认当前任务状态。")); }, 5000);
      this.pending.set(id, value => { clearTimeout(timer); resolve(value); });
      this.child!.send({ type: "activity", id }, error => {
        if (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
      });
    });
  }

  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      const child = this.child;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      if (child.connected) child.send({ type: "shutdown" }, () => {});
      let forced = false;
      const timer = setTimeout(() => {
        forced = true;
        if (process.platform === "win32" && child.pid) {
          spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" })
            .on("error", () => child.kill("SIGKILL"));
        } else child.kill("SIGKILL");
      }, 30000);
      // Only a responsive service finishing admitted database work can refresh
      // the watchdog. Idle sockets and unresponsive processes retain the 30 s guard.
      const draining = (message: ServiceMessage) => {
        if (message?.type === "draining" && message.executing > 0 && !forced) timer.refresh();
      };
      child.on("message", draining);
      await this.exited;
      child.off("message", draining);
      clearTimeout(timer);
      if (forced) throw new Error("退出清理超时，已停止受管进程。请在下次打开时核对未完成任务。");
    })();
  }
}
