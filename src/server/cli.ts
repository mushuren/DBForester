import { productName } from "../shared/brand.js";
import fs from "node:fs/promises";
import path from "node:path";
import { loadSettings, type Overrides } from "../core/config.js";
import { createServer } from "./app.js";
import { AppError } from "../core/errors.js";
async function main() {
  const args = process.argv.slice(2),
    overrides: Overrides = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--help") {
      console.log(
        productName + "\n  --config <TOML>\n  --host <监听地址>\n  --port <端口>\n  --data-dir <新实例目录>\n  --tools-dir <Database Tools 目录>",
      );
      return;
    }
    const value = args[++i];
    if (!value) throw new Error("启动参数缺少值。");
    if (key === "--config") overrides.config = value;
    else if (key === "--host") overrides.host = value;
    else if (key === "--port") overrides.port = Number(value);
    else if (key === "--data-dir") overrides.dataDir = value;
    else if (key === "--tools-dir") overrides.toolsDir = value;
    else throw new Error("未知启动参数：" + key);
  }
  const settings = await loadSettings(overrides);
  try {
    await fs.access(path.join(settings.frontendDir, "index.html"));
  } catch {
    throw new Error("缺少页面构建产物，请先运行 npm run build。");
  }
  const server = await createServer(settings);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await server.close();
  };
  process.once(
    "SIGINT",
    () =>
      void stop().catch(() => {
        process.exitCode = 1;
      }),
  );
  process.once(
    "SIGTERM",
    () =>
      void stop().catch(() => {
        process.exitCode = 1;
      }),
  );
  process.on("message", (message) => {
    if (message === "shutdown") void stop().then(() => process.disconnect?.());
  });
  await server.listen();
  const host =
      settings.host === "0.0.0.0"
        ? "127.0.0.1"
        : settings.host.includes(":")
          ? "[" + settings.host + "]"
          : settings.host,
    url = "http://" + host + ":" + settings.port;
  console.log(productName + " 已启动：" + url);
  if (!server.application.store.initialized())
    console.log(
      "首次管理员设置：" +
        url +
        "/#setup_token=" +
        server.application.instance.bootstrapToken,
    );
  process.send?.({ type: "ready", url });
}
main().catch((error) => {
  console.error(
    error instanceof AppError
      ? error.message
      : (error as NodeJS.ErrnoException).code === "EADDRINUSE"
        ? "监听端口已被占用。"
        : error instanceof Error
          ? error.message
          : "启动失败。",
  );
  process.exitCode = 1;
});
