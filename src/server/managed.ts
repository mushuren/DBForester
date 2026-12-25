import fs from "node:fs/promises";
import type { Socket } from "node:net";
import path from "node:path";
import { createServer } from "./app.js";
import { watchParent } from "../core/process-lifetime.js";
import type { ServiceRequest, ServiceMessage } from "../shared/service-control.js";

type ManagedServer = Awaited<ReturnType<typeof createServer>>;
let server: ManagedServer | undefined;
let starting: Promise<void> | undefined;
let stopping: Promise<void> | undefined;
let disconnected = false;
const unwatch = watchParent(() => void stop());

// Chromium can open a connection without sending its first HTTP request.
// Node's idle HTTP cleanup does not reliably include these preconnections.
function trackPreconnections({ http }: ManagedServer) {
  const listener = http.server;
  const waiting = new Set<Socket>();
  let closing = false;
  listener.on("connection", socket => {
    if (closing && socket.bytesRead === 0) {
      socket.destroy();
      return;
    }
    waiting.add(socket);
    socket.once("close", () => waiting.delete(socket));
  });
  listener.on("request", (request, response) => {
    waiting.delete(request.socket);
    // A request in progress when close started may become idle later.
    response.once("finish", () => {
      if (closing) listener.closeIdleConnections();
    });
  });
  http.addHook("preClose", async () => {
    closing = true;
    // A partially received request may not have emitted 'request' yet.
    for (const socket of waiting) if (socket.bytesRead === 0) socket.destroy();
    listener.closeIdleConnections();
  });
}

function send(message: ServiceMessage) {
  if (process.connected) process.send?.(message);
}
function stop() {
  unwatch();
  disconnected = true;
  return stopping ??= (async () => {
    await starting?.catch(() => {});
    const draining = setInterval(() => {
      const executing = server?.application.commands.activity.executing ?? 0;
      if (executing) send({ type: "draining", executing });
    }, 5000);
    draining.unref();
    try { await server?.close(); }
    finally { clearInterval(draining); }
    if (process.connected) process.disconnect();
  })().catch(() => { process.exitCode = 1; });
}
process.once("disconnect", () => void stop());
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
process.on("message", (message: ServiceRequest) => {
  if (message?.type === "shutdown") void stop();
  else if (message?.type === "activity" && server) {
    send({ type: "activity", id: message.id, ...server.activity(), rssBytes: process.memoryUsage().rss });
  } else if (message?.type === "start" && !starting && !disconnected) {
    starting = (async () => {
      const settings = message.settings;
      await fs.access(path.join(settings.frontendDir, "index.html"));
      server = await createServer(settings);
      if (disconnected) return;
      trackPreconnections(server);
      await server.listen();
      const address = server.http.server.address();
      if (!address || typeof address === "string") throw new Error("无法取得本机服务地址。");
      send({ type: "ready", url: `http://127.0.0.1:${address.port}`,
        ...(!server.application.store.initialized() ? { setupToken: server.application.instance.bootstrapToken } : {}) });
    })().catch(async (error: unknown) => {
      send({ type: "failed", message: error instanceof Error ? error.message : "本机服务启动失败。" });
      await server?.close().catch(() => {});
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    });
  }
});
