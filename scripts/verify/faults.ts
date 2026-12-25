import { responseFor } from '../../src/shared/confirmation.js';
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { BSON, type Document } from "mongodb";
import {
  directories,
  Fixtures,
  Service,
  HttpClient,
  port,
  createConnection,
  execute,
  connectionPath,
  terminal,
  until,
  delay,
  root,
} from "./harness.js";
const directory = path.join(
  root,
  "artifacts/typescript-rebuild",
  "faults-" + Date.now(),
);
await fs.mkdir(directory, { recursive: true });
const binaries = await directories(),
  fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo),
  service = new Service(
    path.join(directory, "instance"),
    binaries.tools,
    await port(),
  );
const records: Document[] = [];
let http: HttpClient, credentials: { password: string };
async function check(name: string, run: () => Promise<unknown>) {
  const start = performance.now();
  try {
    const details = await run();
    records.push({
      name,
      status: "passed",
      milliseconds: performance.now() - start,
      details,
    });
    console.log("PASS " + name);
  } catch (error) {
    records.push({
      name,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
async function job(cid: string, name: string, spec: Document) {
  const submitted = await http.call("POST", connectionPath(cid) + "/jobs", {
    ...spec,
    timeout_seconds: 90,
  });
  return terminal(http, cid, submitted.id);
}
const reviews = new Map<string,ReturnType<typeof responseFor>>();
async function submitGroup(
  cid: string,
  name: string,
  body: Document,
  client = http,
) {
  const base = connectionPath(cid) + "/principal-groups",
    plan = await client.call("POST", base + "/plans", body);
  reviews.set(plan.id, responseFor(plan.requirement,plan.requirement.expected));
  return client.call("POST", base + "/plans/" + plan.id + "/execute", {
    confirmation: reviews.get(plan.id),
    ...(body.action === "create_user"
      ? { command: { ...plan.command, pwd: "Never-persist-group-password" } }
      : {}),
  });
}
try {
  const mongo = await fixtures.standalone();
  await service.start();
  http = new HttpClient(service.url);
  credentials = await service.setup(http);
  const cid = await createConnection(http, mongo.uri, "faults"),
    base = connectionPath(cid);
  await check("MongoDB 原生权限与凭据遮蔽", async () => {
    await mongo.client
      .db("admin")
      .command({
        createUser: "limited",
        pwd: "Limited-password",
        roles: [{ role: "read", db: "faults" }],
      });
    const uri = mongo.uri.replace(/\/\/[^@]+@/, "//limited:Limited-password@"),
      limited = await createConnection(http, uri, "limited");
    const unavailable = await http.call("GET", connectionPath(limited) + "/principal-groups", undefined, 403);
    assert.equal(unavailable.groups, undefined);
    await http.call("POST", connectionPath(limited) + "/principal-groups/plans", { action: "delete", group: { db: "admin", role: "unknown-group" } }, 403);
    await execute(
      http,
      limited,
      "faults",
      { insert: "denied", documents: [{ x: 1 }] },
      {},
      403,
    );
    const connection = await http.call("POST", "/api/connections", {
      name: "nested-auth",
      uri: mongo.uri.replace(/\/\/[^@]+@/, "//"),
      options: { auth: { username: "limited", password: "Limited-password" } },
    });
    assert.equal(connection.connection.options.auth.password, "***");
    assert(
      !JSON.stringify(await http.call("GET", "/api/connections")).includes(
        "Limited-password",
      ),
    );
  });
  await check("写关注错误保留 unknown 且不重放", async () => {
    await mongo.client
      .db("admin")
      .command({
        configureFailPoint: "failCommand",
        mode: { times: 1 },
        data: {
          failCommands: ["insert"],
          writeConcernError: {
            code: 64,
            errmsg: "verification injected uncertainty",
          },
        },
      });
    const result = await execute(
      http,
      cid,
      "faults",
      { insert: "unknown_write", documents: [{ marker: "once" }] },
      {},
      503,
    );
    assert.equal(result.outcome, "unknown");
    assert.equal(
      await mongo.client
        .db("faults")
        .collection("unknown_write")
        .countDocuments(),
      1,
    );
  });
  await check("撤销角色写入不确定后重启核对、不重放与账号密码不落盘", async () => {
    const created = await submitGroup(cid, "faults", {
      action: "create",
      group: { db: "admin", role: "read_faults" },
      display_name: "故障验收组",
      roles: [{ role: "read", db: "faults" }],
    });
    const group = await terminal(http, cid, created.id, true);
    assert.equal(group.state, "verified");
    const role = { db: "admin", role: group.plan.group.role };
    const user = await submitGroup(cid, "faults", {
      action: "create_user",
      database: "faults",
      command: { createUser: "group-created", roles: [] },
      groups: [role],
    });
    assert.equal(user.state, "verified", JSON.stringify(user));
    assert(!JSON.stringify(user).includes("Never-persist-group-password"));
    const row = (
      await mongo.client.db("faults").command({ usersInfo: "group-created" })
    ).users[0];
    assert.equal(row.customData, undefined);
    assert.deepEqual(row.roles, [role]);
    const recovery = await createConnection(http, mongo.uri, "故障恢复连接");
    const discovered = (await http.call("GET", connectionPath(recovery) + "/principal-groups")).groups.find((group: Document) => group.db === role.db && group.role === role.role);
    assert.equal(discovered.display_name, "");
    assert.equal(discovered.member_count, 1);
    await mongo.client
      .db("admin")
      .command({
        configureFailPoint: "failCommand",
        mode: { times: 1 },
        data: {
          failCommands: ["revokeRolesFromUser"],
          writeConcernError: { code: 64, errmsg: "verification uncertainty" },
        },
      });
    const remove = await submitGroup(recovery, "故障恢复连接", {
      action: "members",
      remove: [role],
      targets: [{ database: "faults", user: "group-created" }],
    });
    const uncertain = await terminal(http, recovery, remove.id, true);
    assert.equal(
      uncertain.state,
      "needs_verification",
      JSON.stringify(uncertain),
    );
    await service.close(true);
    await service.start();
    http = new HttpClient(service.url);
    await http.call("POST", "/api/auth/login", { username: "acceptance-admin", password: credentials.password });
    const recoveryBase = connectionPath(recovery) + "/principal-groups";
    assert.equal((await http.call("GET", recoveryBase + "/jobs/" + remove.id)).state, "needs_verification");
    const before = (await mongo.client.db("faults").command({ usersInfo: "group-created" })).users[0];
    const verified = await http.call(
      "POST",
      recoveryBase + "/jobs/" + remove.id + "/recheck",
      {},
    );
    assert.equal(verified.state, "verified", JSON.stringify(verified));
    const repeated = await http.call("POST", recoveryBase + "/plans/" + uncertain.plan_id + "/execute", { confirmation: reviews.get(uncertain.plan_id) });
    assert.equal(repeated.id, remove.id);
    const after = (await mongo.client.db("faults").command({ usersInfo: "group-created" })).users[0];
    assert.deepEqual(BSON.EJSON.serialize(after), BSON.EJSON.serialize(before));
    assert.equal(after.customData, undefined);
    assert.deepEqual(after.roles, []);
  });
  await check("任务执行期间撤销授权后停止后续项", async () => {
    const groups = (await http.call("GET", base + "/principal-groups")).groups,
      role = { db: groups[0].db, role: groups[0].role };
    for (const user of ["revoke-1", "revoke-2", "revoke-3"])
      await mongo.client
        .db("faults")
        .command({ createUser: user, pwd: "Verification-password", roles: [] });
    const member = await http.call("POST", "/api/members", {
      username: "operator",
      password: "Operator-password-123",
    });
    await http.call("PUT", base + "/grants", {
      user_id: member.member.id,
      role: "admin",
    });
    const operator = new HttpClient(service.url);
    await operator.call("POST", "/api/auth/login", {
      username: "operator",
      password: "Operator-password-123",
    });
    await mongo.client
      .db("admin")
      .command({
        configureFailPoint: "failCommand",
        mode: { times: 1 },
        data: {
          failCommands: ["grantRolesToUser"],
          blockConnection: true,
          blockTimeMS: 1500,
        },
      });
    const submitted = await submitGroup(
      cid,
      "faults",
      {
        action: "members",
        add: [role],
        targets: ["revoke-1", "revoke-2", "revoke-3"].map((user) => ({
          database: "faults",
          user,
        })),
      },
      operator,
    );
    await until(async () => {
      const task = await http.call(
        "GET",
        base + "/principal-groups/jobs/" + submitted.id,
      );
      return task.items.some((i: Document) => i.state === "executing");
    });
    await http.call("PUT", base + "/grants", {
      user_id: member.member.id,
      role: null,
    });
    const result = await terminal(http, cid, submitted.id, true);
    assert.equal(result.state, "partial", JSON.stringify(result));
    assert.equal(
      result.items.filter((i: Document) => i.state === "verified").length,
      1,
    );
    assert.equal(
      result.items.filter((i: Document) => i.state === "not_run").length,
      2,
    );
  });
  await check("八种工具及 BSON、监控、GridFS 正则文件能力", async () => {
    async function checkedTool(spec: Document) {
      const result = await job(cid, "faults", spec);
      assert.equal(result.state, "succeeded", JSON.stringify(result));
      assert.equal(result.process_id, null);
      const logs = result.artifacts.filter((f: Document) => f.name === "execution.log");
      assert.equal(logs.length, 1);
      const log = await http.download(base + "/files/" + logs[0].id);
      assert.equal(log.toString("utf8"), result.log);
      await until(async () => !(await fs.readdir(path.join(service.directory, "work"))).includes(result.id));
      assert.equal((await http.call("GET", "/health")).status, "ok");
      return result;
    }
    const bson = await http.upload(
      cid,
      "document.bson",
      BSON.serialize({
        name: "binary",
        value: BSON.Long.fromString("9223372036854775806"),
      }),
    );
    await checkedTool({ tool: "bsondump", input_file_id: bson.id, options: {} });
    for (const tool of ["mongostat", "mongotop"])
      await checkedTool({ tool, options: { rowcount: 1, interval: 1 } });

    const grid = { tool: "mongofiles", database: "faults" };
    const filenames = ["tools-file.bin", "tools-second.bin"];
    for (const filename of filenames) {
      const file = await http.upload(cid, filename, Buffer.from("GridFS round-trip " + filename));
      await checkedTool({ ...grid, options: { action: "put", filename }, input_file_id: file.id });
    }
    for (const options of [
      { action: "list" },
      { action: "search", filename: "tools" },
      { action: "get", filename: filenames[0] },
      { action: "get_regex", filename: "^tools-" },
    ]) {
      const result = await checkedTool({ ...grid, options });
      if (options.action === "list" || options.action === "search") {
        for (const name of filenames) assert.ok(result.log.includes(name));
        continue;
      }
      // A regex download runs a separate worker per file, sharing one task log.
      const downloads = result.artifacts.filter((f: Document) => f.name !== "execution.log");
      const expected = options.action === "get" ? [filenames[0]] : filenames;
      assert.deepEqual(downloads.map((f: Document) => f.name).sort(), expected);
      for (const artifact of downloads)
        assert.equal(
          (await http.download(base + "/files/" + artifact.id)).toString(),
          "GridFS round-trip " + artifact.name,
        );
    }
    for (const filename of filenames)
      await checkedTool({ ...grid, options: { action: "delete", filename } });
  });
  await check("工具写入中服务被终止后不重放并允许核对", async () => {
    const file = await http.upload(
      cid,
      "records.json",
      Buffer.from(
        Array.from({ length: 20 }, (_, i) => JSON.stringify({ item: i })).join(
          "\n",
        ),
      ),
    );
    await mongo.client
      .db("admin")
      .command({
        configureFailPoint: "failCommand",
        mode: { times: 1 },
        data: {
          failCommands: ["insert"],
          blockConnection: true,
          blockTimeMS: 8000,
        },
      });
    const submitted = await http.call("POST", base + "/jobs", {
      tool: "mongoimport",
      database: "faults",
      collection: "interrupted",
      input_file_id: file.id,
      options: {},
    });
    const running = await until(async () => {
      const task = (await http.call("GET", base + "/jobs/" + submitted.id)).job;
      return task.process_id ? task : false;
    });
    await delay(700);
    await service.close(true);
    await until(async () => {
      try {
        process.kill(running.process_id, 0);
        return false;
      } catch {
        return true;
      }
    }, 10000);
    await service.start();
    http = new HttpClient(service.url);
    await http.call("POST", "/api/auth/login", {
      username: "acceptance-admin",
      password: credentials.password,
    });
    const task = (await http.call("GET", base + "/jobs/" + submitted.id)).job;
    assert.equal(task.state, "unknown");
    await delay(8500);
    const count = await mongo.client
      .db("faults")
      .collection("interrupted")
      .countDocuments();
    assert(count <= 20);
    await http.call("POST", base + "/jobs/" + submitted.id + "/verify", {
      result: count === 20 ? "succeeded" : count ? "partial" : "failed",
      note: "直接读取隔离 MongoDB 核对，共 " + count + " 条；未重放。",
    });
    return { observed_count: count, worker_exited: true };
  });
  const source = await fixtures.sharded("source"),
    destination = await fixtures.sharded("destination"),
    sid = await createConnection(http, source.uri, "source"),
    did = await createConnection(http, destination.uri, "destination"),
    config = await createConnection(http, source.config.uri, "source-config");
  await check("分片维护前检查失败保留原因且不产生待恢复状态", async () => {
    const rejected = await job(sid, "source", {
      tool: "mongodump", options: { backup_mode: "consistent", maintenance_confirmed: true,
        config_server_connection_id: cid },
    });
    assert.equal(rejected.state, "failed", JSON.stringify(rejected));
    assert.equal(rejected.error, "配置服务器与当前分片集群不匹配。");
    assert.equal(rejected.recovery, null);
    assert.equal((await source.config.client.db("admin").command({ currentOp: 1 })).fsyncLock, undefined);
  });
  await check("一致性分片备份恢复到新集群并直接核对", async () => {
    await source.client.db("admin").command({ enableSharding: "portable" });
    await source.client
      .db("portable")
      .collection("records")
      .createIndex({ tenant: 1 });
    await source.client
      .db("admin")
      .command({ shardCollection: "portable.records", key: { tenant: 1 } });
    await source.client
      .db("portable")
      .collection("records")
      .insertMany([
        { tenant: 1, data: "one" },
        { tenant: 2, data: "two" },
      ]);
    const backup = await job(sid, "source", {
      tool: "mongodump",
      options: {
        backup_mode: "consistent",
        maintenance_confirmed: true,
        config_server_connection_id: config,
      },
    });
    assert.equal(backup.state, "succeeded", JSON.stringify(backup));
    const archive = await http.call(
      "POST",
      connectionPath(did) + "/files/copy",
      {
        source_connection_id: sid,
        file_id: backup.artifacts.find(
          (f: Document) => f.name === "backup.archive",
        ).id,
      },
    );
    const manifest = await http.call(
      "POST",
      connectionPath(did) + "/files/copy",
      {
        source_connection_id: sid,
        file_id: backup.artifacts.find(
          (f: Document) => f.name === "sharded-manifest.json",
        ).id,
      },
    );
    const restored = await job(did, "destination", {
      tool: "mongorestore",
      input_file_id: archive.id,
      options: {
        restore_mode: "sharded",
        manifest_file_id: manifest.id,
        maintenance_confirmed: true,
      },
    });
    assert.equal(restored.state, "succeeded", JSON.stringify(restored));
    assert.equal(restored.recovery.restored, true);
    assert.equal(
      await destination.client
        .db("portable")
        .collection("records")
        .countDocuments(),
      2,
    );
    assert.deepEqual(
      (await destination.client
        .db("config")
        .collection("collections")
        .findOne({ _id: "portable.records" } as Document))!.key,
      { tenant: 1 },
    );
  });
  await check("分片维护中断持久化与手动恢复", async () => {
    await source.client
      .db("admin")
      .command({
        configureFailPoint: "failCommand",
        mode: { times: 100 },
        data: {
          failCommands: ["find"],
          blockConnection: true,
          blockTimeMS: 10000,
        },
      });
    const submitted = await http.call("POST", connectionPath(sid) + "/jobs", {
      tool: "mongodump",
      options: {
        backup_mode: "consistent",
        maintenance_confirmed: true,
        config_server_connection_id: config,
      },
    });
    await until(async () => {
      const task = (
        await http.call("GET", connectionPath(sid) + "/jobs/" + submitted.id)
      ).job;
      return task.recovery?.lock_acquired && !task.recovery.restored;
    });
    await service.close(true);
    await source.client
      .db("admin")
      .command({ configureFailPoint: "failCommand", mode: "off" });
    await service.start();
    http = new HttpClient(service.url);
    await http.call("POST", "/api/auth/login", {
      username: "acceptance-admin",
      password: credentials.password,
    });
    assert.equal(
      (await http.call("GET", connectionPath(sid) + "/jobs/" + submitted.id))
        .job.state,
      "needs_recovery",
    );
    const recovery = (
      await http.call(
        "POST",
        connectionPath(sid) + "/jobs/" + submitted.id + "/recover",
        {},
      )
    ).job;
    assert.equal(recovery.recovery.restored, true);
    assert.equal(
      (await source.config.client.db("admin").command({ currentOp: 1 }))
        .fsyncLock,
      undefined,
    );
    assert.notEqual(
      (await source.client.db("admin").command({ balancerStatus: 1 })).mode,
      "off",
    );
  });
} catch (error) {
  process.exitCode = 1;
  console.error(error);
} finally {
  await service.close().catch(() => {});
  await fixtures.close();
  await fs.writeFile(
    path.join(directory, "fault-results.json"),
    JSON.stringify(
      {
        status: process.exitCode ? "failed" : "passed",
        environment: process.platform + "-" + process.arch,
        records,
        service_log: service.logs,
      },
      null,
      2,
    ),
  );
  console.log("验收记录：" + directory);
}
