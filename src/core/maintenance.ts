import { shardedManifestFormat } from "../shared/brand.js";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import type { Document, MongoClient } from "mongodb";
import { Store, type Task } from "./store.js";
import { Connections } from "./connections.js";
import { Files } from "./files.js";
import { AppError } from "./errors.js";
import { decode, encode } from "./serialization.js";
const same = (a: unknown, b: unknown) =>
  JSON.stringify(encode(a)) === JSON.stringify(encode(b));
const collectionOptions = new Set(
  "capped size max validator validationLevel validationAction collation timeseries expireAfterSeconds clusteredIndex changeStreamPreAndPostImages viewOn pipeline storageEngine indexOptionDefaults encryptedFields".split(
    " ",
  ),
);
const indexOptions = new Set(
  "key name unique sparse expireAfterSeconds partialFilterExpression collation wildcardProjection hidden weights default_language language_override textIndexVersion 2dsphereIndexVersion bits min max bucketSize storageEngine prepareUnique".split(
    " ",
  ),
);
function invalid(message: string): never {
  throw new AppError(409, "MAINTENANCE", message);
}
export async function hashFile(filename: string, guard = () => {}) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) {
    guard();
    hash.update(chunk);
  }
  return hash.digest("hex");
}
export class Maintenance {
  constructor(
    private store: Store,
    private connections: Connections,
    private files: Files,
    private guard: (task: Task) => void,
  ) {}
  checkpoint(task: Task, step: string, values: Document = {}) {
    Object.assign(task.recovery, { step, ...values });
    this.store.saveTask(task);
  }
  async locks(client: MongoClient) {
    if ((await client.db("admin").command({ hello: 1 })).msg !== "isdbgrid") {
      const locked = !!(await client.db("admin").command({ currentOp: 1 }))
        .fsyncLock;
      return { locked, unlocked: !locked };
    }
    const rows = await client
      .db("admin")
      .aggregate([
        { $currentOp: {} },
        {
          $facet: {
            locked: [{ $match: { fsyncLock: { $exists: true } } }],
            unlocked: [{ $match: { fsyncLock: { $exists: false } } }],
          },
        },
        {
          $project: {
            locked: { $gt: [{ $size: "$locked" }, 0] },
            unlocked: { $gt: [{ $size: "$unlocked" }, 0] },
          },
        },
      ])
      .toArray();
    if (!rows.length) invalid("无法核对分片锁状态。");
    return rows[0] as { locked: boolean; unlocked: boolean };
  }
  private async noSchemaWork(client: MongoClient) {
    const ddl = new Set(
      "create drop dropDatabase createIndexes dropIndexes collMod renameCollection shardCollection refineCollectionShardKey reshardCollection moveChunk moveRange movePrimary moveCollection unshardCollection".split(
        " ",
      ),
    );
    for await (const operation of client
      .db("admin")
      .aggregate([
        { $currentOp: { allUsers: true, localOps: false } },
        { $match: { active: true } },
      ])) {
      if (
        Object.keys(operation.command ?? {}).some((k) => ddl.has(k)) ||
        /reshard|migration|ddlcoordinator/i.test(operation.desc ?? "")
      )
        invalid("检测到结构变更或迁移，请选择空闲维护窗口。");
    }
  }
  async prepareBackup(task: Task): Promise<boolean> {
    const o = task.spec.options;
    if (task.spec.tool !== "mongodump" || o.backup_mode !== "consistent")
      return false;
    const client = await this.connections.get(task.connection_id),
      hello = await client.db("admin").command({ hello: 1 });
    if (hello.msg !== "isdbgrid" && hello.setName) return true;
    if (!o.maintenance_confirmed) invalid("一致性备份需要确认维护窗口。");
    const sharded = hello.msg === "isdbgrid";
    const recovery = {
      kind: sharded ? "sharded" : "standalone",
      restored: false,
      lock_attempted: false,
      lock_acquired: false,
    };
    let config: MongoClient | undefined;
    if (sharded) {
      if (!o.config_server_connection_id)
        invalid("分片一致性备份需要配置服务器连接。");
      config = await this.connections.get(o.config_server_connection_id);
      const info = await config.db("admin").command({ hello: 1 });
      const expected =
          (await client.db("admin").command({ getCmdLineOpts: 1 })).parsed
            ?.sharding?.configDB ?? "",
        [set, hosts] = expected.split("/");
      if (
        !info.isWritablePrimary ||
        !info.configsvr ||
        set !== info.setName ||
        !info.hosts?.some((host: string) => hosts?.split(",").includes(host))
      )
        invalid("配置服务器与当前分片集群不匹配。");
      if (
        (await this.locks(client)).locked ||
        (await this.locks(config)).locked
      )
        invalid("已有 fsync 锁，未领取维护锁。");
      await this.noSchemaWork(client);
      await this.noSchemaWork(config);
      const status = await client.db("admin").command({ balancerStatus: 1 });
      task.recovery = { ...recovery, config_server_connection_id: o.config_server_connection_id };
      this.checkpoint(task, "stopping_balancer", {
        config_server_connection_id: o.config_server_connection_id,
        balancer_was_enabled: status.mode !== "off",
        balancer_stop_attempted: true,
      });
      this.guard(task);
      await client.db("admin").command({ balancerStop: 1, maxTimeMS: 30000 });
      const stopped = await client.db("admin").command({ balancerStatus: 1 });
      if (stopped.mode !== "off" || stopped.inBalancerRound)
        invalid("均衡器未停止。");
      await this.noSchemaWork(client);
    } else {
      if ((await this.locks(client)).locked)
        invalid("已有 fsync 锁，未领取维护锁。");
      task.recovery = recovery;
    }
    this.guard(task);
    this.checkpoint(task, "acquiring_lock", { lock_attempted: true });
    await client.db("admin").command({ fsync: 1, lock: true });
    this.checkpoint(task, "lock_acquired", { lock_acquired: true });
    if (config && !(await this.locks(config)).locked) {
      this.guard(task);
      this.checkpoint(task, "acquiring_config_lock", {
        config_lock_attempted: true,
      });
      await config.db("admin").command({ fsync: 1, lock: true });
      this.checkpoint(task, "config_lock_acquired", {
        config_lock_acquired: true,
      });
    }
    await this.verifyLocks(task);
    this.checkpoint(task, "lock_verified");
    return false;
  }
  async verifyLocks(task: Task) {
    const r = task.recovery;
    if (!r || r.restored || r.kind === "sharded_restore") return;
    for (const cid of [
      task.connection_id,
      ...(r.kind === "sharded" ? [r.config_server_connection_id] : []),
    ]) {
      const state = await this.locks(await this.connections.get(cid));
      if (!state.locked || state.unlocked)
        invalid("备份期间维护锁丢失，不能将产物标为一致性备份。");
    }
  }
  private index(index: Document) {
    const out = { ...index };
    for (const key of ["v", "ns", "background", "buildUUID"]) delete out[key];
    if (
      !out.key ||
      !out.name ||
      Object.keys(out).some((k) => !indexOptions.has(k))
    )
      invalid("索引元数据无法安全移植。");
    return out;
  }
  private async sharding(
    client: MongoClient,
    database: string,
    info: Document,
  ) {
    const timeseries = info.options?.timeseries,
      ns = database + "." + (timeseries ? "system.buckets." : "") + info.name;
    const row = await client
      .db("config")
      .collection("collections")
      .findOne({ _id: ns } as Document);
    if (!row || row.unsplittable || row.dropped) return null;
    let key = row.key;
    if (timeseries) {
      key = {};
      for (const [field, value] of Object.entries(row.key)) {
        if (field === "meta" || field.startsWith("meta."))
          key[timeseries.metaField + field.slice(4)] = value;
        else if (field === "control.min." + timeseries.timeField)
          key[timeseries.timeField] = value;
        else invalid("时间序列分片键无法移植。");
      }
    }
    return { key, unique: !!row.unique };
  }
  async capture(task: Task, archive: string, target: string) {
    const client = await this.connections.get(task.connection_id),
      collections = [];
    for (const database of (await client.db("admin").admin().listDatabases())
      .databases) {
      if (["admin", "config", "local"].includes(database.name)) continue;
      for await (const info of client
        .db(database.name)
        .listCollections({}, { nameOnly: false })) {
        this.guard(task);
        if (info.name.startsWith("system.") && info.name !== "system.js")
          continue;
        const options = info.options ?? {};
        if (Object.keys(options).some((k) => !collectionOptions.has(k)))
          invalid("集合元数据无法安全移植。");
        const collection = client.db(database.name).collection(info.name);
        collections.push({
          database: database.name,
          name: info.name,
          type: info.type,
          options: encode(options),
          indexes:
            info.type === "view"
              ? []
              : encode(
                  (await collection.listIndexes().toArray()).map((i) =>
                    this.index(i),
                  ),
                ),
          count:
            info.type === "view"
              ? null
              : String(await collection.countDocuments()),
          sharding: encode(await this.sharding(client, database.name, info)),
        });
      }
    }
    const manifest = {
      format: shardedManifestFormat,
      server_version: (await client.db("admin").command({ buildInfo: 1 }))
        .version,
      gzip: !!task.spec.options.gzip,
      archive_sha256: await hashFile(archive, () => this.guard(task)),
      collections,
    };
    const content = JSON.stringify(manifest);
    if (Buffer.byteLength(content) > 16 * 1024 * 1024)
      invalid("分片元数据超过 16 MiB。");
    await fs.writeFile(target, content, { flag: "wx", mode: 0o600 });
    await this.verifyLocks(task);
    this.checkpoint(task, "manifest_captured", {
      collection_count: collections.length,
    });
  }
  private async load(task: Task) {
    const file = await this.files.resolve(
      task.connection_id,
      task.spec.options.manifest_file_id,
    );
    if (file.size > 16 * 1024 * 1024) invalid("分片清单过大。");
    let manifest: Document | undefined;
    try {
      manifest = JSON.parse(await fs.readFile(file.path, "utf8"));
    } catch {
      invalid("分片清单格式无效。");
    }
    if (
      !manifest ||
      typeof manifest !== "object" ||
      Array.isArray(manifest) ||
      manifest!.format !== shardedManifestFormat ||
      Object.keys(manifest!).some(
        (key) =>
          ![
            "format",
            "server_version",
            "gzip",
            "archive_sha256",
            "collections",
          ].includes(key),
      ) ||
      typeof manifest!.gzip !== "boolean" ||
      !Array.isArray(manifest!.collections) ||
      !/^[a-f0-9]{64}$/.test(manifest!.archive_sha256)
    )
      invalid("分片清单内容无效。");
    const seen = new Set<string>();
    for (const row of manifest!.collections) {
      if (
        typeof row.database !== "string" ||
        !row.database ||
        /[/\\. "$*<>:|?\0]/.test(row.database) ||
        ["admin", "config", "local"].includes(row.database) ||
        typeof row.name !== "string" ||
        !row.name ||
        /[\0\r\n]/.test(row.name) ||
        (row.name.startsWith("system.") && row.name !== "system.js")
      )
        invalid("分片清单包含无效命名空间。");
      const ns = row.database + "." + row.name;
      if (seen.has(ns)) invalid("分片清单包含重复集合。");
      seen.add(ns);
      if (
        !["view", "collection", "timeseries"].includes(row.type) ||
        !row.options ||
        Object.keys(row.options).some((k) => !collectionOptions.has(k)) ||
        !Array.isArray(row.indexes) ||
        (row.type !== "view" &&
          (typeof row.count !== "string" ||
            !/^(0|[1-9][0-9]*)$/.test(row.count)))
      )
        invalid("分片清单集合描述无效。");
      for (const index of row.indexes) this.index(decode(index));
      if (row.sharding) {
        const shard = decode(row.sharding);
        if (
          !shard.key ||
          !Object.keys(shard.key).length ||
          typeof shard.unique !== "boolean" ||
          row.type === "view" ||
          Object.values(shard.key).some(
            (v) => v !== "hashed" && Number(v) !== 1,
          )
        )
          invalid("分片键无效。");
      }
    }
    const archive = await this.files.resolve(
      task.connection_id,
      task.spec.input_file_id,
    );
    if (
      (await hashFile(archive.path, () => this.guard(task))) !==
      manifest!.archive_sha256
    )
      invalid("归档摘要与分片清单不符。");
    if (
      "gzip" in task.spec.options &&
      task.spec.options.gzip !== manifest!.gzip
    )
      invalid("压缩设置与清单不符。");
    task.spec.options.gzip = manifest!.gzip;
    this.store.saveTask(task);
    return manifest!;
  }
  private async checkCollection(
    client: MongoClient,
    row: Document,
    after = false,
  ) {
    const database = client.db(row.database),
      info = await database
        .listCollections({ name: row.name }, { nameOnly: false })
        .next();
    if (!info) {
      if (after) invalid("恢复后缺少集合：" + row.database + "." + row.name);
      return null;
    }
    if (
      info.type !== row.type ||
      !same(info.options ?? {}, decode(row.options))
    )
      invalid("目标集合选项不一致：" + row.name);
    if (row.type !== "view") {
      if (
        String(await database.collection(row.name).countDocuments()) !==
        (after ? row.count : "0")
      )
        invalid("目标集合非空或恢复后数量不一致：" + row.name);
      const actual = (
          await database.collection(row.name).listIndexes().toArray()
        ).map((i) => this.index(i)),
        expected = row.indexes.map((i: Document) => decode(i));
      if (
        (after && actual.length !== expected.length) ||
        actual.some(
          (i) =>
            !expected.some((v: Document) => v.name === i.name && same(i, v)),
        )
      )
        invalid("目标索引不一致：" + row.name);
    }
    const sharding = await this.sharding(client, row.database, info);
    if (
      (after || sharding) &&
      !same(sharding, row.sharding ? decode(row.sharding) : null)
    )
      invalid("目标分片键不一致：" + row.name);
    return info;
  }
  async prepareRestore(task: Task) {
    if (
      task.spec.tool !== "mongorestore" ||
      task.spec.options.restore_mode !== "sharded"
    )
      return undefined;
    const manifest = await this.load(task),
      client = await this.connections.get(task.connection_id);
    if ((await client.db("admin").command({ hello: 1 })).msg !== "isdbgrid")
      invalid("分片恢复需要已建立的 mongos 目标。");
    await this.noSchemaWork(client);
    for (const row of manifest.collections) {
      this.guard(task);
      await this.checkCollection(client, row);
    }
    const ddl = await this.connections.get(task.connection_id, undefined, "structure");
    const status = await client.db("admin").command({ balancerStatus: 1 });
    task.recovery = {
      kind: "sharded_restore",
      restored: false,
      balancer_was_enabled: status.mode !== "off",
      balancer_stop_attempted: true,
    };
    this.checkpoint(task, "stopping_balancer");
    this.guard(task);
    await client.db("admin").command({ balancerStop: 1, maxTimeMS: 30000 });
    const stopped = await client.db("admin").command({ balancerStatus: 1 });
    if (stopped.mode !== "off" || stopped.inBalancerRound)
      invalid("均衡器未停止。");
    task.execution_started = true;
    this.store.saveTask(task);
    for (const row of manifest.collections) {
      this.guard(task);
      this.checkpoint(task, "preparing_collection", {
        namespace: row.database + "." + row.name,
      });
      const info = await this.checkCollection(client, row);
      if (row.type === "view") continue;
      if (!info)
        await ddl
          .db(row.database)
          .command({ create: row.name, ...decode(row.options) });
      if (
        row.sharding &&
        (!info || !(await this.sharding(client, row.database, info)))
      ) {
        const shard = decode(row.sharding),
          key = Object.entries(shard.key),
          indexes = row.indexes.map((i: Document) => decode(i));
        const index = indexes.find(
          (i: Document) =>
            same(Object.entries(i.key).slice(0, key.length), key) &&
            !i.partialFilterExpression &&
            !i.sparse &&
            (!shard.unique || i.unique),
        );
        if (!index) invalid("缺少可用的分片键索引：" + row.name);
        this.guard(task);
        await ddl
          .db(row.database)
          .command({ createIndexes: row.name, indexes: [index] });
        this.guard(task);
        await ddl.db("admin").command({
          shardCollection: row.database + "." + row.name,
          key: shard.key,
          unique: shard.unique,
          ...(row.options.collation ? { collation: { locale: "simple" } } : {}),
        });
      }
    }
    this.checkpoint(task, "restoring_archive");
    return manifest;
  }
  async verifyRestore(task: Task, manifest: Document) {
    const client = await this.connections.get(task.connection_id);
    for (const row of manifest.collections) {
      this.guard(task);
      await this.checkCollection(client, row, true);
    }
    this.checkpoint(task, "restore_verified", {
      verified_collections: manifest.collections.length,
    });
  }
  async restore(task: Task, manual = false) {
    const r = task.recovery;
    if (!r || r.restored) return;
    const client = await this.connections.get(task.connection_id);
    for (const [attempted, acquired, cid] of [
      [
        "config_lock_attempted",
        "config_lock_acquired",
        r.config_server_connection_id,
      ],
      ["lock_attempted", "lock_acquired", task.connection_id],
    ]) {
      if (!r[attempted]) continue;
      if (!r[acquired] && !manual)
        invalid("维护锁执行结果不确定，请人工核对后恢复。");
      const target = await this.connections.get(cid);
      this.checkpoint(task, "unlocking");
      if ((await this.locks(target)).locked)
        await target.db("admin").command({ fsyncUnlock: 1 });
      const state = await this.locks(target);
      if (state.locked || !state.unlocked) invalid("维护锁尚未解除。");
      this.checkpoint(task, "unlocked", {
        [attempted]: false,
        [acquired]: false,
      });
    }
    if (
      r.kind === "sharded" &&
      (
        await this.locks(
          await this.connections.get(r.config_server_connection_id),
        )
      ).locked
    )
      invalid("配置服务器仍处于锁定状态。");
    if (r.balancer_stop_attempted && r.balancer_was_enabled) {
      this.checkpoint(task, "restoring_balancer");
      await client.db("admin").command({ balancerStart: 1, maxTimeMS: 30000 });
      if (
        (await client.db("admin").command({ balancerStatus: 1 })).mode === "off"
      )
        invalid("均衡器尚未恢复。");
    }
    this.checkpoint(task, "restored", { restored: true });
  }
}
