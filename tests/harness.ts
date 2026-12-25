import fs from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import { createServer } from "../src/server/app.js";
import type { Settings } from "../src/core/config.js";

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

export async function fixture(t: TestContext, overrides: Partial<Settings> = {}) {
  const root = path.resolve("out/regression");
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, "instance-"));
  const server = await createServer({
    root: path.resolve("."), configPath: path.resolve("dbforester.toml"),
    dataDir, host: "127.0.0.1", port: 9100,
    frontendDir: path.resolve("dist/web"), cookieSecure: false,
    sessionSeconds: 28800, maxUploadBytes: 1024 * 1024, ...overrides,
  });
  t.after(async () => {
    await server.close();
    if (path.dirname(path.resolve(dataDir)) !== root) throw new Error("Invalid test directory");
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const app = server.application;
  const admin = await app.auth.setup("admin", "regression-password", app.instance.bootstrapToken);
  const headers = (session: typeof admin) => ({
    cookie: "dbforester_session=" + session.secret,
    "x-csrf-token": session.csrf_token,
  });
  function connection(cid = "test", name = "Test") {
    app.store.run("INSERT INTO connections(id,name,secret,read_only,created_at,updated_at,position) VALUES (?,?,?,?,?,?,?)", cid, name, "unused", 0, 1, 1, 0);
    return cid;
  }
  return { ...server, app, admin, headers, connection, dataDir };
}
