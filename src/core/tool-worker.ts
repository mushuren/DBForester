import { spawn, type ChildProcess } from "node:child_process";
import { watchParent } from "./process-lifetime.js";
let child: ChildProcess | undefined,
  closing = false,
  finished = false;
const unwatch = watchParent(stop);
function stop() {
  unwatch();
  if (finished) return;
  closing = true;
  if (child && child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
  else process.exitCode = 1;
}
function complete(code: number, signal: string | null = null) {
  // A failed spawn can emit both error and close.
  if (finished) return;
  unwatch();
  finished = true;
  process.exitCode = code;
  if (process.connected)
    process.send?.({ code, signal }, () => {
      if (process.connected) process.disconnect();
    });
}
process.once("disconnect", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.once(
  "message",
  (message: { executable: string; args: string[]; cwd: string }) => {
    if (closing) return;
    child = spawn(message.executable, message.args, {
      cwd: message.cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout!.pipe(process.stdout);
    child.stderr!.pipe(process.stderr);
    child.once("error", () => complete(1));
    child.once("close", (code, signal) => complete(code ?? 1, signal));
  },
);
