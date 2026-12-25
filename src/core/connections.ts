import { productName } from "../shared/brand.js";
import { defaultTimeouts, type CommandClass, type CommandTimeouts } from "../shared/command-timeouts.js";
import { MongoClient, type MongoClientOptions, type Document } from "mongodb";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Store, runtimeRevision, type ConnectionRow } from "./store.js";
import type { Capabilities } from "../shared/permissions.js";
import { DetectionCache, PermissionProbe } from "./permission-probe.js";
import { querySourceKeys } from "./query-source.js";
import { Vault } from "./security.js";
import { AppError } from "./errors.js";
import { topology } from "./deployment.js";
export interface ConnectionSecret {
  uri: string;
  options: Document;
  timeouts?: CommandTimeouts;
}
export interface ResolvedConnection extends ConnectionRow, ConnectionSecret {}
const sensitive = /password|secret|token|authmechanismproperties/i;
const fileOptions = new Set([
  "tlscafile",
  "tlscertificatekeyfile",
  "tlscrlfile",
]);
const forbidden = new Set([
  "host",
  "port",
  "connect",
  "serverapi",
  "autoencryption",
  "monitorcommands",
  "promotevalues",
  "promotelongs",
  "usebigint64",
  "raw",
  "bsonregularexpression",
  "servermonitoringmode",
]);
/** Display only the seed hosts. Never echo the authentication path or URI options. */
export function targetAddress(uri: string): string {
  const authority = /^mongodb(?:\+srv)?:\/\/([^/?#]+)/.exec(uri)?.[1] ?? "";
  const hosts = authority.slice(authority.lastIndexOf("@") + 1);
  if (!hosts || /[%\s\\]/.test(hosts)) return "地址已隐藏";
  return uri.startsWith("mongodb+srv://") ? "SRV " + hosts : hosts;
}
export function environmentOf(row: ConnectionRow) {
  return row.environment_name && row.environment_color
    ? {name: row.environment_name, color: row.environment_color} : null;
}
export function publicOptions(options: Document): Document {
  return Object.fromEntries(
    Object.entries(options).map(([k, v]) => [
      k,
      sensitive.test(k)
        ? "***"
        : v && typeof v === "object" && !Array.isArray(v)
          ? publicOptions(v)
          : v,
    ]),
  );
}
export function restoreMasked(value: Document, previous: Document): Document {
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      v === "***"
        ? previous[k]
        : v && typeof v === "object" && !Array.isArray(v)
          ? restoreMasked(v, previous[k] ?? {})
          : v,
    ]),
  );
}
export async function validateConnection(
  secret: ConnectionSecret,
  dataDir: string,
): Promise<void> {
  const { uri, options } = secret;
  if (
    !/^mongodb(?:\+srv)?:\/\//.test(uri) ||
    uri.length > 16384 ||
    uri.includes("\0")
  )
    throw new AppError(422, "INVALID_URI", "请填写有效的 MongoDB URI。");
  const entries = [
    ...Object.entries(options),
    ...new URLSearchParams(uri.split("?")[1] ?? ""),
  ];
  for (const [key, value] of entries) {
    const lower = key.toLowerCase();
    if (forbidden.has(lower) || key.startsWith("$"))
      throw new AppError(422, "INVALID_OPTION", "该驱动选项不允许从页面设置。");
    if (lower === "w" && Number(value) === 0)
      throw new AppError(422, "INVALID_OPTION", "不能使用未确认写入 w=0。");
    if (
      lower.includes("timeoutms") &&
      (!Number.isInteger(Number(value)) ||
        Number(value) < 1 ||
        Number(value) > 120000)
    )
      throw new AppError(
        422,
        "INVALID_OPTION",
        "超时必须在 1–120000 毫秒之间。",
      );
    if (fileOptions.has(lower)) {
      let directory: string, candidate: string;
      try {
        directory = await fs.realpath(path.join(dataDir, "certificates"));
        candidate = await fs.realpath(path.resolve(String(value)));
      } catch {
        throw new AppError(422, "CERTIFICATE_PATH", "证书文件不存在。");
      }
      const relative = path.relative(directory, candidate);
      if (
        relative.startsWith("..") ||
        path.isAbsolute(relative) ||
        !(await fs.stat(candidate)).isFile()
      )
        throw new AppError(
          422,
          "CERTIFICATE_PATH",
          "TLS 文件必须位于本实例 certificates 目录。",
        );
    }
  }
  // Constructing a driver validates URI/options without opening network connections.
  try {
    const probe = new MongoClient(uri, options as MongoClientOptions);
    await probe.close();
  } catch {
    throw new AppError(422, "INVALID_URI", "MongoDB URI 或驱动选项无效。");
  }
}
const clientTimeouts = new WeakMap<MongoClient, CommandTimeouts>();
export function communicationLimit(client: MongoClient, kind: CommandClass) {
  return (clientTimeouts.get(client) ?? defaultTimeouts)[kind] * 1000;
}

export function connectionSecret(body: {
  uri?: string; options?: Document; timeouts?: Partial<CommandTimeouts>;
}, previous?: ConnectionSecret): ConnectionSecret {
  const uri = body.uri || previous?.uri;
  if (!uri) throw new AppError(422,"INVALID_URI","请填写有效的 MongoDB URI。");
  const options = body.options === undefined ? previous?.options ?? {} :
    previous ? restoreMasked(body.options, previous.options) : body.options;
  return {uri, options, timeouts: {...defaultTimeouts, ...previous?.timeouts, ...body.timeouts}};
}

function clientOptions(row: ConnectionSecret, timeout: number): MongoClientOptions {
  return {
    ...row.options,
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    waitQueueTimeoutMS: 5000,
    socketTimeoutMS: timeout,
    appName: productName,
    // Never replay an application write after an ambiguous acknowledgement.
    retryWrites: false,
    maxPoolSize: 20,
    maxIdleTimeMS: 60000,
    promoteLongs: false,
    promoteValues: false,
  };
}

function checkVersion(info:Document) {
  if (
    Number(info.versionArray?.[0] ?? String(info.version).split(".")[0]) < 8
  )
    throw new AppError(
      422,
      "MONGODB_VERSION",
      "此工具要求 MongoDB 8.0 或更高版本。",
    );
}

export class Connections {
  readonly permissions = new PermissionProbe();
  readonly capabilities = new DetectionCache<Capabilities>();
  private clients = new Map<
    string,
    { cid: string; revision: number; hosts: Set<string>; promise: Promise<MongoClient> }
  >();
  constructor(
    private store: Store,
    private vault: Vault,
    private dataDir: string,
  ) {}
  resolve(cid: string): ResolvedConnection {
    const row = this.store.get<ConnectionRow>(
      "SELECT * FROM connections WHERE id=?",
      cid,
    );
    if (!row) throw new AppError(404, "CONNECTION_NOT_FOUND", "连接不存在。");
    return { ...row, ...this.vault.decrypt<ConnectionSecret>(row.secret) };
  }
  private querySources = new Map<string, { revision: number; keys: ReturnType<typeof querySourceKeys> }>();
  querySource(row: ConnectionRow, secret?: ConnectionSecret) {
    const revision = runtimeRevision(row);
    const cached = this.querySources.get(row.id);
    if (cached?.revision === revision) return cached.keys;
    const keys = querySourceKeys(this.vault, row.id, secret ?? this.vault.decrypt<ConnectionSecret>(row.secret));
    this.querySources.set(row.id, {revision, keys});
    return keys;
  }
  present(row: ConnectionRow, role: string, platformAdmin = false) {
    const secret = this.vault.decrypt<ConnectionSecret>(row.secret);
    const address = targetAddress(secret.uri);
    return {
      id: row.id,
      name: row.name,
      environment: environmentOf(row),
      target_address: address,
      source_id: this.querySource(row, secret)?.id,
      masked_uri: address.startsWith("SRV ") ? "mongodb+srv://" + address.slice(4) : "mongodb://" + address,
      options: platformAdmin ? publicOptions(secret.options) : undefined,
      timeouts: secret.timeouts ?? defaultTimeouts,
      read_only: !!row.read_only,
      role,
      created_at: row.created_at,
      updated_at: row.updated_at,
      runtime_revision: runtimeRevision(row),
    };
  }
  /** This client has no persistent ID, pool entry, permissions cache or operation record. */
  async testDraft(secret:ConnectionSecret, signal:AbortSignal) {
    await validateConnection(secret, this.dataDir);
    signal.throwIfAborted();
    const timeout = (secret.timeouts ?? defaultTimeouts).query * 1000;
    const client = new MongoClient(secret.uri, clientOptions(secret, timeout));
    const close = () => client.close().catch(()=>{});
    signal.addEventListener("abort",close,{once:true});
    try {
      const admin = client.db("admin");
      const hello = await admin.command({hello:1}, {signal});
      const info = await admin.command({buildInfo:1}, {signal});
      checkVersion(info);
      const version = typeof info.version === "string" ? info.version.match(/^\d+\.\d+(?:\.\d+)?/)?.[0] : undefined;
      return {ok:true, version, topology:topology(hello)};
    } finally {
      signal.removeEventListener("abort",close);
      await close();
    }
  }
  // The driver binds socket timeouts to a client. Share equal budgets, and keep
  // a stable client for the entire lifetime of a session, including its cursors.
  async get(cid: string, node?: string, purpose: CommandClass | "session" = "query"): Promise<MongoClient> {
    const row = this.resolve(cid),
      limits = row.timeouts ?? defaultTimeouts,
      timeout = (purpose === "session" ? Math.max(limits.query, limits.write, limits.structure) : limits[purpose]) * 1000,
      key = cid + "|" + timeout + "|" + (node ?? ""),
      cached = this.clients.get(key);
    if (cached?.revision === runtimeRevision(row)) return cached.promise;
    if (cached) {
      this.clients.delete(key);
      await cached.promise.then((c) => c.close()).catch(() => {});
    }
    const hosts = new Set<string>();
    const promise = this.connect(row, timeout, hosts, node);
    this.clients.set(key, { cid, revision: runtimeRevision(row), hosts, promise });
    try {
      return await promise;
    } catch (error) {
      if (this.clients.get(key)?.promise === promise) this.clients.delete(key);
      throw error;
    }
  }
  private async connect(
    row: ResolvedConnection,
    timeout: number,
    hosts: Set<string>,
    node?: string,
  ): Promise<MongoClient> {
    await validateConnection(
      { uri: row.uri, options: row.options },
      this.dataDir,
    );
    let uri = row.uri;
    const options = clientOptions(row, timeout);
    if (node) {
      const base = await this.get(row.id),
        hello = await base.db("admin").command({ hello: 1 });
      const allowed = new Set<string>([
        ...(hello.hosts ?? []),
        ...(hello.passives ?? []),
        ...(hello.arbiters ?? []),
        ...(hello.me ? [hello.me] : []),
      ]);
      if (!allowed.has(node))
        throw new AppError(
          422,
          "INVALID_NODE",
          "目标节点不属于已发现的拓扑，请单独建立连接。",
        );
      const match = uri.match(
        /^mongodb(\+srv)?:\/\/([^/]*)(\/[^?]*)?(?:\?(.*))?$/,
      )!;
      const authority = match[2],
        auth = authority.includes("@")
          ? authority.slice(0, authority.lastIndexOf("@") + 1)
          : "";
      const query = new URLSearchParams(match[4] ?? "");
      for (const k of [...query.keys()])
        if (
          [
            "replicaset",
            "directconnection",
            "loadbalanced",
            "srvservicename",
            "srvmaxhosts",
          ].includes(k.toLowerCase())
        )
          query.delete(k);
      for (const k of Object.keys(options))
        if (
          [
            "replicaset",
            "directconnection",
            "loadbalanced",
            "srvservicename",
            "srvmaxhosts",
          ].includes(k.toLowerCase())
        )
          delete (options as Document)[k];
      if (match[1]) options.tls ??= true;
      options.directConnection = true;
      uri =
        "mongodb://" +
        auth +
        node +
        (match[3] ?? "/") +
        (query.size ? "?" + query : "");
    }
    const client = new MongoClient(uri, options);
    // Multiple saved connections can use different accounts or seed lists for
    // the same deployment. Only retain driver-discovered endpoints in memory.
    client.on("topologyDescriptionChanged", ({ newDescription }) => {
      hosts.clear();
      for (const host of newDescription.servers.keys()) hosts.add(host);
      if (client.options.srvHost) hosts.add(client.options.srvHost);
    });
    try {
      await client.connect();
      const info = await client.db("admin").command({ buildInfo: 1 });
      checkVersion(info);
      clientTimeouts.set(client, row.timeouts ?? defaultTimeouts);
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
  }
  invalidateAuthorization(cid: string, scope: "connection" | "deployment" = "connection") {
    const affected = new Set([cid]);
    if (scope === "deployment") {
      const hosts = new Set<string>();
      for (const pool of this.clients.values()) {
        if (pool.cid === cid) for (const host of pool.hosts) hosts.add(host);
      }
      for (const pool of this.clients.values()) {
        if ([...pool.hosts].some(host => hosts.has(host))) affected.add(pool.cid);
      }
    }
    for (const id of affected) {
      this.permissions.invalidate(id);
      this.capabilities.invalidate(id);
    }
  }
  async invalidate(cid: string) {
    this.querySources.delete(cid);
    this.invalidateAuthorization(cid);
    const selected = [...this.clients].filter(([k]) => k.startsWith(cid + "|"));
    for (const [k] of selected) this.clients.delete(k);
    await Promise.allSettled(
      selected.map(async ([, v]) => (await v.promise).close()),
    );
  }
  async close() {
    this.querySources.clear();
    this.permissions.clear();
    this.capabilities.clear();
    const selected = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(
      selected.map(async (v) => (await v.promise).close()),
    );
  }
}
