import { createServer as createVite, type ViteDevServer } from "vite";
import { createServer } from "../src/server/app.js";
import { loadSettings } from "../src/core/config.js";
const settings = await loadSettings();
const api = await createServer(settings);
let vite: ViteDevServer | undefined;
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await vite?.close();
  await api.close();
}
try {
  await api.listen();
  const host =
    settings.host === "0.0.0.0"
      ? "127.0.0.1"
      : settings.host.includes(":")
        ? "[" + settings.host + "]"
        : settings.host;
  const target = "http://" + host + ":" + settings.port;
  vite = await createVite({
    configFile: "vite.config.ts",
    server: { proxy: { "/api": target, "/health": target } },
  });
  await vite.listen();
  console.log("开发页面：http://127.0.0.1:5173");
  if (!api.application.store.initialized())
    console.log(
      "首次管理员设置：http://127.0.0.1:5173/#setup_token=" +
        api.application.instance.bootstrapToken,
    );
} catch (error) {
  await close();
  throw error;
}
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
