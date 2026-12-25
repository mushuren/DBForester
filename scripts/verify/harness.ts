import { commandReview, responseFor, type Destination } from '../../src/shared/confirmation.js';
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { pathToFileURL } from "node:url";
import { spawn, fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { MongoClient, type Document } from "mongodb";
import assert from "node:assert/strict";
import { DesktopRuntime } from "./desktop-runtime.js";
export const root = path.resolve(".");
export const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
export async function port(): Promise<number> {
  const server = net.createServer();
  server.listen(20000 + Math.floor(Math.random() * 40000), "127.0.0.1");
  await once(server, "listening");
  const value = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return value;
}
export async function until<T>(
  check: () => Promise<T | false>,
  timeout = 30000,
): Promise<T> {
  const end = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const result = await check();
      if (result) return result as T;
    } catch (error) {
      last = error;
    }
    await delay(200);
  }
  throw new Error(
    "等待条件超时" +
      (last instanceof Error ? ": " + last.name + " " + last.message : ""),
  );
}
export async function directories({
  env = process.env,
  runtime = path.join(root, ".runtime"),
  fallbackTools,
}: { env?: NodeJS.ProcessEnv; runtime?: string; fallbackTools?: () => string } = {}) {
  const { MONGO_BIN_DIR, MONGO_TOOLS_DIR } = env;
  if (MONGO_BIN_DIR && MONGO_TOOLS_DIR) return { mongo: MONGO_BIN_DIR, tools: MONGO_TOOLS_DIR };

  const names = (await fs.readdir(runtime, { withFileTypes: true }))
    .filter((v) => v.isDirectory())
    .map((v) => v.name);
  const server = names.find((n) => n.startsWith("mongodb-") && !n.includes("database-tools"));
  const toolkit = names.find((n) => n.startsWith("mongodb-database-tools"));
  const mongo = MONGO_BIN_DIR || (server && path.join(runtime, server, "bin"));
  if (!mongo) throw new Error("找不到 MongoDB Server，请设置 MONGO_BIN_DIR。");
  const tools = MONGO_TOOLS_DIR || (toolkit && path.join(runtime, toolkit, "bin")) || fallbackTools?.();
  if (!tools) throw new Error("找不到 MongoDB Database Tools，请设置 MONGO_TOOLS_DIR。");
  return { mongo, tools };
}
export class Fixtures {
  readonly children: ChildProcess[] = [];
  readonly clients: MongoClient[] = [];
  constructor(
    readonly directory: string,
    readonly binary: string,
  ) {}
  async process(name: "mongod" | "mongos", args: string[], label: string) {
    await fs.mkdir(this.directory, { recursive: true });
    const child = spawn(
      path.join(
        this.binary,
        name + (process.platform === "win32" ? ".exe" : ""),
      ),
      [
        ...args,
        "--setParameter",
        "enableTestCommands=true",
        "--bind_ip",
        "127.0.0.1",
        "--logpath",
        path.join(this.directory, label + ".log"),
      ],
      { windowsHide: true, shell: false, stdio: ["ignore", "ignore", "pipe"] },
    );
    let output = "";
    child.stderr?.on("data", (b) => {
      output = (output + b).slice(-4000);
    });
    child.once("error", (error) => {
      output = error.message;
    });
    this.children.push(child);
    await delay(100);
    if (child.exitCode !== null)
      throw new Error(label + " 启动失败：" + output);
    return child;
  }
  async node(label: string, extra: string[] = []) {
    const p = await port(),
      db = path.join(this.directory, label);
    await fs.mkdir(db, { recursive: true });
    const child = await this.process(
      "mongod",
      [
        "--port",
        String(p),
        "--dbpath",
        db,
        "--wiredTigerCacheSizeGB",
        "0.25",
        "--setParameter",
        "diagnosticDataCollectionEnabled=false",
        ...extra,
      ],
      label,
    );
    const uri = "mongodb://127.0.0.1:" + p + "/?directConnection=true";
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 15000,
      connectTimeoutMS: 30000,
    });
    this.clients.push(client);
    await until(async () => {
      if (child.exitCode !== null) throw new Error("mongod 已退出");
      await client.connect();
      await client.db("admin").command({ ping: 1 });
      return true;
    }, 45000);
    return { port: p, child, uri, client };
  }
  async standalone() {
    const node = await this.node("standalone", ["--auth"]),
      password = randomBytes(16).toString("hex");
    await node.client
      .db("admin")
      .command({
        createUser: "acceptance-root",
        pwd: password,
        roles: ["root"],
      });
    const uri =
        "mongodb://acceptance-root:" +
        password +
        "@127.0.0.1:" +
        node.port +
        "/?authSource=admin&directConnection=true",
      client = new MongoClient(uri);
    await client.connect();
    this.clients.push(client);
    return { ...node, uri, client };
  }
  async replica(name = "acceptance", members = 1, kind?: "config" | "shard") {
    const nodes: Awaited<ReturnType<Fixtures["node"]>>[] = [];
    for (let index = 0; index < members; index++)
      nodes.push(
        await this.node(name + "-" + index, [
          "--replSet",
          name,
          "--oplogSize",
          "128",
          ...(kind === "config"
            ? ["--configsvr"]
            : kind === "shard"
              ? ["--shardsvr"]
              : []),
        ]),
      );
    await nodes[0].client
      .db("admin")
      .command({
        replSetInitiate: {
          _id: name,
          ...(kind === "config" ? { configsvr: true } : {}),
          members: nodes.map((node, index) => ({
            _id: index,
            host: "127.0.0.1:" + node.port,
          })),
        },
      });
    await until(async () => {
      for (const node of nodes)
        if (
          (await node.client.db("admin").command({ hello: 1 }))
            .isWritablePrimary === true
        )
          return true;
      return false;
    }, 60000);
    const uri =
      "mongodb://" +
      nodes.map((n) => "127.0.0.1:" + n.port).join(",") +
      "/?replicaSet=" +
      name;
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    this.clients.push(client);
    return { uri, client, nodes };
  }
  async sharded(name = "sharded") {
    const config = await this.replica(name + "cfg", 1, "config"),
      shards = [];
    for (let i = 0; i < 2; i++)
      shards.push(await this.replica(name + "s" + i, 1, "shard"));
    const p = await port(),
      child = await this.process(
        "mongos",
        [
          "--port",
          String(p),
          "--configdb",
          name + "cfg/127.0.0.1:" + config.nodes[0].port,
        ],
        name + "router",
      );
    const uri = "mongodb://127.0.0.1:" + p,
      client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 15000,
        connectTimeoutMS: 30000,
      });
    this.clients.push(client);
    await until(async () => {
      await client.connect();
      await client.db("admin").command({ ping: 1 });
      return true;
    }, 60000);
    for (let i = 0; i < shards.length; i++)
      await client
        .db("admin")
        .command({
          addShard: name + "s" + i + "/127.0.0.1:" + shards[i].nodes[0].port,
        });
    return { uri, client, config, shards, child };
  }
  async close() {
    await Promise.allSettled(
      this.clients.map((c) =>
        c
          .db("admin")
          .command({ shutdown: 1, force: true }, { timeoutMS: 2000 }),
      ),
    );
    await Promise.allSettled(this.clients.map((c) => c.close()));
    for (const child of this.children)
      if (child.exitCode === null) child.kill("SIGKILL");
    await Promise.allSettled(
      this.children.map((child) =>
        child.exitCode !== null
          ? Promise.resolve()
          : Promise.race([once(child, "exit"), delay(5000)]),
      ),
    );
  }
}
export class HttpClient {
  cookie = "";
  csrf = "";
  constructor(readonly base: string) {}
  async call<T = Document>(
    method: string,
    route: string,
    body?: unknown,
    expected = 200,
    extra: Record<string, string> = {},
  ): Promise<T> {
    const response = await fetch(this.base + route, {
      method,
      headers: {
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...(this.csrf ? { "X-CSRF-Token": this.csrf } : {}),
        ...(body !== undefined && !(body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...extra,
      },
      body:
        body === undefined
          ? undefined
          : body instanceof FormData
            ? body
            : JSON.stringify(body),
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) {
      const next = new Map(
        this.cookie
          .split("; ")
          .filter(Boolean)
          .map((v) => v.split(/=(.*)/s).slice(0, 2) as [string, string]),
      );
      for (const cookie of cookies) {
        const [key, value] = cookie.split(";")[0].split(/=(.*)/s);
        next.set(key, value);
      }
      this.cookie = [...next].map(([k, v]) => k + "=" + v).join("; ");
    }
    const value = (await response.json()) as Document;
    // Simulate an explicit acknowledgement for isolated fixture setup only.
    // The raw HTTP tests and browser tests exercise missing/incorrect proofs separately.
    if (response.status === 409 && value.error?.code === 'CONFIRMATION_REQUIRED' &&
        value.error.details?.requirement && expected !== 409 && body && typeof body === 'object' &&
        !(body instanceof FormData) && !('confirmation' in body)) {
      const rule = value.error.details.requirement;
      return this.call<T>(method,route,{...body,confirmation:responseFor(rule,rule.expected,true)},expected,extra);
    }
    assert.equal(
      response.status,
      expected,
      method + " " + route + " " + JSON.stringify(value),
    );
    if (value.csrf_token) this.csrf = value.csrf_token;
    return value as T;
  }
  async download(route: string) {
    const response = await fetch(this.base + route, {
      headers: { Cookie: this.cookie },
    });
    assert.equal(response.status, 200);
    return Buffer.from(await response.arrayBuffer());
  }
  async upload(cid: string, name: string, bytes: Uint8Array) {
    const data = new FormData();
    data.set("file", new Blob([Uint8Array.from(bytes)]), name);
    return this.call("POST", "/api/connections/" + cid + "/files", data);
  }
}
export class Service {
  desktop?: DesktopRuntime;
  readonly directory: string;
  child?: ChildProcess;
  url = "";
  logs = "";
  peakRss = 0;
  currentRss = 0;
  private memoryTimer?: ReturnType<typeof setInterval>;
  electronPeakWorkingSet = 0;
  constructor(
    directory: string,
    readonly tools: string,
    readonly listeningPort: number,
    mode: "auto" | "web" = "auto",
  ) {
    const desktop = mode !== "web" && process.env.DESKTOP_EXECUTABLE;
    this.directory = desktop ? path.join(directory, "data") : directory;
    if (desktop)
      this.desktop = new DesktopRuntime(directory, path.resolve(desktop));
  }
  async start() {
    const begin = performance.now();
    if (this.desktop) {
      await this.desktop.start();
      this.url = this.desktop.url;
      this.child = this.desktop.launched!;
      const sample = async () => {
        const value = await this.desktop!.memory();
        this.currentRss = value.serviceRss;
        this.peakRss = Math.max(this.peakRss, value.serviceRss);
        this.electronPeakWorkingSet = Math.max(this.electronPeakWorkingSet, value.electronWorkingSet);
      };
      await sample();
      this.memoryTimer = setInterval(() => { void sample().catch(() => {}); }, 250);
      return performance.now() - begin;
    }
    await fs.mkdir(this.directory, { recursive: true });
    this.child = fork(
      path.join(root, "dist/server/server/cli.js"),
      [
        "--data-dir",
        this.directory,
        "--port",
        String(this.listeningPort),
        "--tools-dir",
        this.tools,
      ],
      {
        silent: true,
        windowsHide: true,
        cwd: root,
        execArgv: [
          "--import",
          pathToFileURL(path.join(root, "scripts/verify/metrics.ts")).href,
        ],
      },
    );
    this.child.on("message", (message: any) => {
      if (message?.type === "acceptance-memory") {
        this.currentRss = message.rss;
        this.peakRss = Math.max(this.peakRss, message.rss);
      }
    });
    this.child.stdout!.on("data", (b) => {
      this.logs = (
        this.logs +
        b
          .toString()
          .replace(/setup_token=[A-Za-z0-9_-]+/g, "setup_token=[hidden]")
      ).slice(-20000);
    });
    this.child.stderr!.on("data", (b) => {
      this.logs = (this.logs + b).slice(-20000);
    });
    this.url = "http://127.0.0.1:" + this.listeningPort;
    await until(async () => {
      if (this.child?.exitCode !== null) throw new Error(this.logs);
      return (await fetch(this.url + "/health")).ok;
    }, 30000);
    return performance.now() - begin;
  }
  async close(hard = false) {
    clearInterval(this.memoryTimer);
    if (this.desktop) return hard ? this.desktop.crashService() : this.desktop.close();
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    if (hard) child.kill("SIGKILL");
    else child.send("shutdown");
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      child.kill("SIGKILL");
    }, 30000);
    await once(child, "exit");
    clearTimeout(timer);
    if (expired) throw new Error("Shutdown timed out");
  }
  async setup(client: HttpClient) {
    const instance = JSON.parse(
        await fs.readFile(path.join(this.directory, "instance.json"), "utf8"),
      ),
      password = "Verify-" + randomBytes(16).toString("hex");
    const result = await client.call("POST", "/api/auth/setup", {
      username: "acceptance-admin",
      password,
      setup_token: instance.bootstrapToken,
    });
    return { password, result };
  }
}
const connections = new Map<string, Destination>();
export function fixtureConnection(id:string) {
  const result = connections.get(id);
  if(!result) throw new Error('Unknown fixture connection');
  return result;
}
export async function createConnection(
  http: HttpClient,
  uri: string,
  name: string,
  readOnly = false,
) {
  const value = await http.call("POST", "/api/connections", {
    name,
    uri,
    read_only: readOnly,
  });
  connections.set(value.id, value.connection);
  return value.id as string;
}
export const connectionPath = (cid: string) => "/api/connections/" + cid;
export async function execute(
  http: HttpClient,
  cid: string,
  database: string,
  command: Document,
  extra: Document = {},
  status = 200,
) {
  const target = connections.get(cid) ?? (await http.call("GET", "/api/connections")).connections.find((row: Destination) => row.id===cid);
  const rule = target && commandReview(target,{database,command,...extra});
  return http.call(
    "POST",
    connectionPath(cid) + "/execute",
    { database, command, confirmation: rule && responseFor(rule, rule.expected, true), ...extra },
    status,
  );
}
export async function terminal(
  http: HttpClient,
  cid: string,
  jid: string,
  group = false,
) {
  return until(async () => {
    const value = await http.call(
        "GET",
        connectionPath(cid) +
          (group ? "/principal-groups" : "") +
          "/jobs/" +
          jid,
      ),
      job = group ? value : value.job;
    return ["queued", "running", "cancelling"].includes(job.state)
      ? false
      : job;
  }, 120000);
}
