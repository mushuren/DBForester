import { fixtureConnection } from './harness.js';
import { fileReview, responseFor } from '../../src/shared/confirmation.js';
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { BSON, Long, Decimal128, ObjectId, Binary } from "mongodb";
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
  delay,
  root,
} from "./harness.js";

const selected = process.argv[2] ?? "all";
const directory = path.join(
  root,
  "artifacts/typescript-rebuild",
  new Date().toISOString().replace(/[:.]/g, "-") + "-" + selected,
);
await fs.mkdir(directory, { recursive: true });
const binaries = await directories(),
  fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo),
  service = new Service(
    path.join(directory, "中文 空格实例"),
    binaries.tools,
    await port(),
  );
const results: {
    name: string;
    status: string;
    milliseconds: number;
    details?: unknown;
  }[] = [],
  metrics: Record<string, unknown> = {
    environment: process.platform + "-" + process.arch,
    node: process.version,
  };
const check = async (name: string, run: () => Promise<unknown>) => {
  const start = performance.now();
  try {
    const detail = await run();
    results.push({
      name,
      status: "passed",
      milliseconds: performance.now() - start,
      details: detail,
    });
    console.log("PASS " + name);
  } catch (error) {
    results.push({
      name,
      status: "failed",
      milliseconds: performance.now() - start,
      details: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};
let http: HttpClient, credentials: { password: string };
async function group(cid: string, body: Record<string, unknown>) {
  const plan = await http.call(
    "POST",
    connectionPath(cid) + "/principal-groups/plans",
    body,
  );
  const job = await http.call(
    "POST",
    connectionPath(cid) + "/principal-groups/plans/" + plan.id + "/execute",
    { confirmation: responseFor(plan.requirement,plan.requirement.expected) },
  );
  return terminal(http, cid, job.id, true);
}
async function tool(
  cid: string,
  spec: Record<string, unknown>,
  expected = "succeeded",
) {
  const submitted = await http.call("POST", connectionPath(cid) + "/jobs", {
      ...spec,
      timeout_seconds: 60,
    }),
    job = await terminal(http, cid, submitted.id);
  assert.equal(job.state, expected, JSON.stringify(job));
  return job;
}
try {
  metrics.startup_ms = await service.start();
  http = new HttpClient(service.url);
  await check("首次设置与管理员会话", async () => {
    assert.equal(
      (await http.call("GET", "/api/auth/status")).initialized,
      false,
    );
    credentials = await service.setup(http);
    assert.equal(
      (await http.call("GET", "/api/auth/me")).user.username,
      "acceptance-admin",
    );
    await http.call(
      "POST",
      "/api/auth/setup",
      { username: "other", password: "other-password", setup_token: "wrong" },
      403,
    );
    await http.call("GET", "/api/not-found", undefined, 404);
    return { sqlite: "better-sqlite3", path: "中文及空格" };
  });
  const standalone = await fixtures.standalone(),
    cid = await createConnection(http, standalone.uri, "standalone"),
    prefix = connectionPath(cid);
  await check("连接、拓扑、命令目录和诊断", async () => {
    assert.equal(
      (await http.call("POST", prefix + "/test", {})).topology,
      "standalone",
    );
    assert((await http.call("GET", "/api/catalog")).commands.length >= 150);
    assert(
      (await http.call("GET", prefix + "/capabilities")).commands.includes(
        "find",
      ),
    );
    assert(
      (
        await http.call("GET", prefix + "/overview")
      ).buildInfo.version.startsWith("8.0"),
    );
  });
  const db = standalone.client.db("acceptance");
  await check("BUG-019 单机拒绝启动事务，普通会话仍可用", async () => {
    const caps = await http.call("GET", prefix + "/capabilities");
    assert.equal(caps.transactions.supported, false);
    const denied = await http.call("POST", prefix + "/contexts", {database:"acceptance",kind:"transaction"},422);
    assert.equal(denied.error.code, "TRANSACTION_UNSUPPORTED");
    const session = await http.call("POST",prefix + "/contexts",{database:"acceptance",kind:"session"});
    await http.call("POST",prefix + "/contexts/"+session.context_id+"/action",{action:"close"});
  });
  await check("文档写入与 Canonical EJSON 类型保真", async () => {
    await execute(
      http,
      cid,
      "acceptance",
      { insert: "unsafe", documents: [{ value: 9007199254740992 }] },
      {},
      422,
    );
    assert.equal(await db.collection("unsafe").countDocuments(), 0);
    const document = {
      _id: new ObjectId(),
      large: Long.fromString("9223372036854775806"),
      decimal: Decimal128.fromString("12345678901234567890.12345678901234"),
      date: new Date("2020-01-02T03:04:05.006Z"),
      bytes: new Binary(Buffer.from([0, 1, 127, 255]), 128),
      nested: { n: Long.fromString("-9223372036854775807") },
    };
    await execute(http, cid, "acceptance", {
      insert: "types",
      documents: [BSON.EJSON.serialize(document, { relaxed: false })],
    });
    const value = await execute(http, cid, "acceptance", {
      find: "types",
      filter: { _id: { $oid: document._id.toHexString() } },
    });
    assert.deepEqual(
      value.result.documents[0],
      BSON.EJSON.serialize(document, { relaxed: false }),
    );
    const direct = await db
      .collection("types")
      .findOne({ _id: document._id }, { promoteLongs: false });
    assert.equal((direct!.large as Long).toString(), document.large.toString());
  });
  await check("游标分页、聚合、索引与逐项失败", async () => {
    await db
      .collection<{ _id: number; group?: number }>("pages")
      .insertMany(
        Array.from({ length: 237 }, (_, i) => ({ _id: i, group: i % 3 })),
      );
    const start = performance.now();
    let response = await execute(http, cid, "acceptance", {
        find: "pages",
        sort: { _id: 1 },
      }),
      rows = response.result.documents;
    while (response.context_id) {
      response = await http.call(
        "POST",
        prefix + "/contexts/" + response.context_id + "/action",
        { action: "next" },
      );
      rows = rows.concat(response.result.documents);
    }
    assert.equal(rows.length, 237);
    assert.equal(new Set(rows.map((r: any) => r._id.$numberInt)).size, 237);
    metrics.page_237_ms = performance.now() - start;
    const aggregate = await execute(http, cid, "acceptance", {
      aggregate: "pages",
      pipeline: [{ $group: { _id: "$group", count: { $sum: 1 } } }],
      cursor: {},
    });
    assert.equal(aggregate.result.documents.length, 3);
    await execute(http, cid, "acceptance", {
      createIndexes: "pages",
      indexes: [{ key: { group: 1 }, name: "group_1" }],
    });
    assert(
      (
        await db
          .collection<{ _id: number; group?: number }>("pages")
          .listIndexes()
          .toArray()
      ).some((i) => i.name === "group_1"),
    );
    const partial = await execute(
      http,
      cid,
      "acceptance",
      {
        insert: "pages",
        documents: [{ _id: 1000 }, { _id: 0 }, { _id: 1001 }],
        ordered: false,
      },
      {},
      422,
    );
    assert.equal(partial.outcome, "partial");
    assert.equal(
      await db
        .collection<{ _id: number; group?: number }>("pages")
        .countDocuments({ _id: { $in: [1000, 1001] } }),
      2,
    );
  });
  let memberId: string, reader: HttpClient;
  await check("MongoDB 8 bulkWrite 游标逐项结果", async () => {
    const value = await execute(http, cid, "admin", {
      bulkWrite: 1,
      nsInfo: [{ ns: "acceptance.bulk" }],
      ops: [
        { insert: 0, document: { _id: "one" } },
        { insert: 0, document: { _id: "one" } },
        { insert: 0, document: { _id: "two" } },
      ],
      ordered: false,
      errorsOnly: false,
    });
    assert.equal(value.outcome, "partial");
    assert.equal(value.result.documents.length, 3);
    assert.equal(await db.collection("bulk").countDocuments(), 2);
  });
  await check("成员、连接授权、只读限制及撤销清理", async () => {
    const member = await http.call("POST", "/api/members", {
      username: "reader",
      password: "Reader-password-123",
    });
    memberId = member.member.id;
    await http.call("PUT", prefix + "/grants", {
      user_id: memberId,
      role: "reader",
    });
    reader = new HttpClient(service.url);
    await reader.call("POST", "/api/auth/login", {
      username: "reader",
      password: "Reader-password-123",
    });
    await execute(reader, cid, "acceptance", { find: "pages", limit: 1 });
    await execute(
      reader,
      cid,
      "acceptance",
      { insert: "pages", documents: [{ _id: 2000 }] },
      {},
      403,
    );
    await reader.call("GET", "/api/members", undefined, 403);
    const session = await reader.call("POST", prefix + "/contexts", {
      kind: "session",
      database: "acceptance",
    });
    await http.call("PUT", prefix + "/grants", {
      user_id: memberId,
      role: null,
    });
    await reader.call(
      "POST",
      prefix + "/contexts/" + session.context_id + "/action",
      { action: "refresh" },
      404,
    );
    await http.call("PUT", prefix + "/grants", {
      user_id: memberId,
      role: "reader",
    });
    await reader.call(
      "POST",
      prefix + "/contexts/" + session.context_id + "/action",
      { action: "refresh" },
      404,
    );
    await http.call("PUT", "/api/members/" + memberId, { disabled: true });
    await reader.call("GET", "/api/auth/me", undefined, 401);
    const readOnly = await createConnection(
      http,
      standalone.uri,
      "readonly",
      true,
    );
    await execute(
      http,
      readOnly,
      "acceptance",
      { drop: "pages" },
      {},
      403,
    );
  });
  await check("账号角色与用途分组预览、执行、核对", async () => {
    await execute(http, cid, "acceptance", {
      createUser: "same-name",
      pwd: "Mongo-test-password",
      roles: [{ role: "read", db: "acceptance" }],
      customData: { profile: { note: "保留" } },
    });
    await execute(http, cid, "otherdb", {
      createUser: "same-name",
      pwd: "Mongo-test-password",
      roles: [],
    });
    const created = await group(cid, {
      action: "create",
      group: { db: "admin", role: "export_readers" },
      display_name: "导出用途",
      roles: [{ role: "read", db: "acceptance" }],
      privileges: [],
    });
    assert.equal(created.state, "verified", JSON.stringify(created));
    const groupRef = { db: "admin", role: "export_readers" };
    assert.equal(created.plan.group.role, groupRef.role);
    const added = await group(cid, {
      action: "members",
      add: [groupRef],
      targets: [{ database: "acceptance", user: "same-name" }],
    });
    assert.equal(added.state, "verified", JSON.stringify(added));
    const current = (await db.command({ usersInfo: "same-name" })).users[0];
    assert.deepEqual(current.customData.profile, { note: "保留" });
    assert.deepEqual(current.customData, { profile: { note: "保留" } });
    assert.deepEqual(new Set(current.roles), new Set([groupRef, { db: "acceptance", role: "read" }]));
    assert.equal(
      (
        await standalone.client
          .db("otherdb")
          .command({ usersInfo: "same-name" })
      ).users[0].customData,
      undefined,
    );
    assert.equal(
      (await http.call("GET", prefix + "/principal-groups")).groups[0]
        .member_count,
      1,
    );
    const checked = await http.call(
      "POST",
      prefix + "/principal-groups/jobs/" + added.id + "/recheck",
      {},
    );
    assert.equal(checked.state, "verified");
    await execute(http, cid, "acceptance", {
      grantRolesToUser: "same-name", roles: [{ db: "acceptance", role: "readWrite" }],
    });
    await execute(http, cid, "acceptance", {
      revokeRolesFromUser: "same-name", roles: [{ db: "acceptance", role: "readWrite" }],
    });
    await execute(http, cid, "acceptance", {
      updateUser: "same-name", roles: current.roles,
    });
    const preserved = (await db.command({ usersInfo: "same-name" })).users[0];
    assert.deepEqual(preserved.customData, current.customData);
    assert.deepEqual(new Set(preserved.roles), new Set(current.roles));
    const externalName = "CN=Audit Regression";
    const externalPlan = await http.call("POST", prefix + "/principal-groups/plans", {
      action: "create_user", database: "$external", groups: [groupRef],
      command: { createUser: externalName, roles: [] },
    });
    const externalTask = await http.call("POST", prefix + "/principal-groups/plans/" + externalPlan.id + "/execute", {
      confirmation: responseFor(externalPlan.requirement,externalName), command: externalPlan.command,
    });
    assert.equal(externalTask.state, "verified", JSON.stringify(externalTask));
    const external = (await standalone.client.db("$external").command({ usersInfo: externalName })).users[0];
    assert.equal(external.customData, undefined);
    assert.deepEqual(external.roles, [groupRef]);
    assert.equal((await group(cid, { action: "members", remove: [groupRef], targets: [{ database: "$external", user: externalName }] })).state, "verified");
    await execute(http, cid, "$external", { dropUser: externalName });
    await execute(
      http,
      cid,
      "admin",
      { dropRole: groupRef.role },
      {},
      409,
    );
    const removed = await group(cid, {
      action: "members",
      remove: [groupRef],
      targets: [{ database: "acceptance", user: "same-name" }],
    });
    assert.equal(removed.state, "verified");
    await group(cid, { action: "members", add: [groupRef], targets: [{ database: "acceptance", user: "same-name" }] });
    await execute(http, cid, "acceptance", { dropUser: "same-name" });
    const deleted = await group(cid, { action: "delete", group: groupRef });
    assert.equal(deleted.state, "verified");
    assert.equal(
      (await http.call("GET", prefix + "/principal-groups")).groups.length,
      0,
    );
  });
  await check("GridFS 大文件流式往返", async () => {
    const bytes = randomBytes(16 * 1024 * 1024),
      digest = createHash("sha256").update(bytes).digest("hex"),
      form = new FormData();
    form.set("file", new Blob([bytes]), "中文 large.bin");
    const begin = performance.now(),
      result = await http.call(
        "POST",
        prefix + "/gridfs?database=acceptance",
        form, 200, {
          'X-Confirmation-Kind':'click',
          'X-Confirmation-Target':fileReview(fixtureConnection(cid),'acceptance','fs','中文 large.bin').target,
        },
      );
    const content = await http.download(
      prefix +
        "/gridfs/" +
        encodeURIComponent(JSON.stringify(result.id)) +
        "?database=acceptance",
    );
    assert.equal(createHash("sha256").update(content).digest("hex"), digest);
    metrics.file_16MiB_ms = performance.now() - begin;
    metrics.harness_rss_bytes = process.memoryUsage().rss;
    metrics.server_rss_after_file_bytes = service.currentRss;
    const list = await http.call("GET", prefix + "/gridfs?database=acceptance");
    assert.equal(list.files.length, 1);
    await http.call(
      "DELETE",
      prefix +
        "/gridfs/" +
        encodeURIComponent(JSON.stringify(result.id)) +
        "?database=acceptance",
      {confirmation:responseFor(fileReview(fixtureConnection(cid),'acceptance','fs','中文 large.bin',result.id),'中文 large.bin')},
    );
    assert.equal(await db.collection("fs.files").countDocuments(), 0);
  });
  await check("官方工具导出、导入、备份及恢复到新目标", async () => {
    const statuses = await http.call("GET", "/api/tools");
    assert.equal(statuses.tools.filter((t: any) => t.available).length, 8);
    const exported = await tool(cid, {
      tool: "mongoexport",
      database: "acceptance",
      collection: "types",
      options: {},
    });
    const file = exported.artifacts.find((f: any) => f.name === "export.json");
    assert(file);
    assert((await http.download(prefix + "/files/" + file.id)).length > 0);
    await tool(cid, {
      tool: "mongoimport",
      database: "imported",
      collection: "types",
      input_file_id: file.id,
      options: {},
    });
    assert.equal(
      await standalone.client
        .db("imported")
        .collection("types")
        .countDocuments(),
      1,
    );
    const dumped = await tool(cid, {
      tool: "mongodump",
      database: "acceptance",
      collection: "types",
      options: {},
    });
    const archive = dumped.artifacts.find(
      (f: any) => f.name === "backup.archive",
    );
    assert(archive);
    await tool(cid, {
      tool: "mongorestore",
      input_file_id: archive.id,
      options: { ns_from: "acceptance.types", ns_to: "restored.types" },
    });
    const restored = await standalone.client
      .db("restored")
      .collection("types")
      .findOne({}, { promoteLongs: false });
    assert.equal((restored!.large as Long).toString(), "9223372036854775806");
  });
  await check("工具超时、取消与日志产物", async () => {
    const timeout = await http.call("POST", prefix + "/jobs", {
      tool: "mongostat",
      options: { rowcount: 100, interval: 1 },
      timeout_seconds: 1,
    });
    assert.equal((await terminal(http, cid, timeout.id)).state, "timed_out");
    const queued = await http.call("POST", prefix + "/jobs", {
      tool: "mongostat",
      options: { rowcount: 100, interval: 1 },
    });
    await delay(500);
    await http.call("POST", prefix + "/jobs/" + queued.id + "/cancel", {});
    const cancelled = await terminal(http, cid, queued.id);
    assert.equal(cancelled.state, "cancelled");
    assert(cancelled.artifacts.some((f: any) => f.name === "execution.log"));
  });
  if (["all", "replica"].includes(selected)) {
    const replica = await fixtures.replica("acceptanceRs", 3),
      rid = await createConnection(http, replica.uri, "replica"),
      rp = connectionPath(rid);
    await check("BUG-001 提交失败后不能脱离事务继续写入", async () => {
      const records = replica.client.db("tx").collection<{_id:number}>("failed");
      await records.insertOne({ _id: 1 });
      const { context_id } = await http.call("POST", rp + "/contexts", {
        database: "tx", kind: "transaction",
      });
      const insert = (id: number, status = 200) =>
        execute(http, rid, "tx", { insert: "failed", documents: [{ _id: id }] }, { context_id }, status);
      await insert(780);
      const duplicate = await insert(1, 422);
      assert.equal(duplicate.error.details.writeErrors[0].code, 11000);
      const failed = await http.call("POST", rp + "/contexts/" + context_id + "/action",
        { action: "commit" }, 503);
      assert.equal(failed.error.details.code, 251);
      await insert(781, 404);
      const status = await http.call("GET", rp + "/contexts");
      assert(!status.contexts.some((c: {id:string}) => c.id === context_id));
      await insert(781, 404);
      assert.equal(await records.countDocuments({ _id: { $in: [780, 781] } }), 0);
    });
    await check("BUG-013 同账号另一次登录退出时保留本次事务", async () => {
      const second = new HttpClient(service.url);
      await second.call("POST", "/api/auth/login", {username:"acceptance-admin",password:credentials.password});
      const begin = (client: HttpClient) => client.call("POST", rp + "/contexts", {database:"tx",kind:"transaction"});
      await replica.client.db("tx").createCollection("logins");
      const a = await begin(http), b = await begin(second);
      for (const [client, txn, id] of [[http, a, "a"], [second, b, "b"]] as const) {
        await execute(client, rid, "tx", { insert:"logins", documents:[{_id:id}] }, {context_id:txn.context_id});
      }
      await second.call("POST", "/api/auth/logout");
      const active = await http.call("GET", rp + "/contexts");
      assert.deepEqual(active.contexts.map((c:{id:string})=>c.id), [a.context_id]);
      await http.call("POST", rp + "/contexts/" + a.context_id + "/action", {action:"commit"});
      assert.deepEqual(await replica.client.db("tx").collection("logins").find().toArray(), [{_id:"a"}]);
    });
    await check("BUG-004 连接原样保存和改名保留事务与变更订阅", async () => {
      const records=await replica.client.db("tx").createCollection("renameChecks");
      const stream=await http.call("POST",rp+"/contexts",{database:"tx",kind:"change_stream",collection:"renameChecks"});
      const txn=await http.call("POST",rp+"/contexts",{database:"tx",kind:"transaction"});
      await execute(http,rid,"tx",{insert:"renameChecks",documents:[{kind:"kept"}]},{context_id:txn.context_id});
      const before=(await http.call("GET","/api/connections")).connections.find((entry:{id:string})=>entry.id===rid);
      const form={name:before.name,revision:before.updated_at,options:before.options,read_only:false};
      const same=await http.call("PUT",rp,form);
      assert.equal(same.connection.updated_at,form.revision);
      const renamed=await http.call("PUT",rp,{...form,name:"replica renamed"});
      assert.equal(renamed.connection.runtime_revision,form.revision);
      assert.equal(await records.countDocuments(),0);
      await http.call("POST",rp+"/contexts/"+txn.context_id+"/action",{action:"commit"});
      assert.equal(await records.countDocuments({kind:"kept"}),1);
      const events=await http.call("POST",rp+"/contexts/"+stream.context_id+"/action",{action:"next"});
      assert(events.result.documents.some((row:{fullDocument?:{kind:string}})=>row.fullDocument?.kind==="kept"));
      await http.call("POST",rp+"/contexts/"+stream.context_id+"/action",{action:"close"});
    });
    await check("副本集事务提交、回滚与变更订阅", async () => {
      const session = await http.call("POST", rp + "/contexts", {
        database: "tx",
        kind: "transaction",
      });
      await execute(
        http,
        rid,
        "tx",
        { insert: "records", documents: [{ _id: "commit" }] },
        { context_id: session.context_id },
      );
      await http.call(
        "POST",
        rp + "/contexts/" + session.context_id + "/action",
        { action: "commit" },
      );
      assert.equal(
        await replica.client.db("tx").collection("records").countDocuments(),
        1,
      );
      const rollback = await http.call("POST", rp + "/contexts", {
        database: "tx",
        kind: "transaction",
      });
      await execute(
        http,
        rid,
        "tx",
        { insert: "records", documents: [{ _id: "abort" }] },
        { context_id: rollback.context_id },
      );
      await http.call(
        "POST",
        rp + "/contexts/" + rollback.context_id + "/action",
        { action: "abort" },
      );
      assert.equal(
        await replica.client.db("tx").collection("records").countDocuments(),
        1,
      );
      const stream = await http.call("POST", rp + "/contexts", {
        database: "tx",
        collection: "records",
        kind: "change_stream",
      });
      await replica.client
        .db("tx")
        .collection("records")
        .insertOne({ _id: "stream" } as any);
      const events = await http.call(
        "POST",
        rp + "/contexts/" + stream.context_id + "/action",
        { action: "next" },
      );
      assert(
        events.result.documents.some((r: any) => r.operationType === "insert"),
      );
      await http.call(
        "POST",
        rp + "/contexts/" + stream.context_id + "/action",
        { action: "close" },
      );
    });
  }
  if (["all", "sharded"].includes(selected)) {
    const sharded = await fixtures.sharded(),
      sid = await createConnection(http, sharded.uri, "sharded"),
      configId = await createConnection(http, sharded.config.uri, "config");
    await check("BUG-019 分片集群事务可提交和回滚", async () => {
      const records = sharded.client.db("txchecks").collection("records");
      await records.insertOne({kind:"initial"});
      const path = connectionPath(sid) + "/contexts";
      for (const action of ["commit","abort"]) {
        const {context_id} = await http.call("POST",path,{database:"txchecks",kind:"transaction"});
        await execute(http,sid,"txchecks",{insert:"records",documents:[{kind:action}]},{context_id});
        await http.call("POST",path+"/"+context_id+"/action",{action});
        assert.equal(await records.countDocuments({kind:action}),action === "commit" ? 1 : 0);
      }
    });
    await check("分片诊断与一致性备份维护恢复", async () => {
      await execute(
        http,
        sid,
        "admin",
        { enableSharding: "shardedAcceptance" },
        {},
      );
      await execute(http, sid, "shardedAcceptance", {
        createIndexes: "records",
        indexes: [{ key: { key: 1 }, name: "key_1" }],
      });
      await execute(
        http,
        sid,
        "admin",
        { shardCollection: "shardedAcceptance.records", key: { key: 1 } },
        {},
      );
      await sharded.client
        .db("shardedAcceptance")
        .collection("records")
        .insertMany([{ key: 1 }, { key: 2 }]);
      const job = await http.call("POST", connectionPath(sid) + "/jobs", {
        tool: "mongodump",
        options: {
          backup_mode: "consistent",
          maintenance_confirmed: true,
          config_server_connection_id: configId,
        },
        timeout_seconds: 120,
      });
      const completed = await terminal(http, sid, job.id);
      assert.equal(completed.state, "succeeded", JSON.stringify(completed));
      assert.equal(completed.recovery.restored, true);
      const manifest = completed.artifacts.find(
        (f: any) => f.name === "sharded-manifest.json",
      );
      assert(manifest);
      const content = await http.download(connectionPath(sid) + "/files/" + manifest.id);
      assert.equal(JSON.parse(content.toString("utf8")).format, "dbforester-sharded-manifest");
      metrics.sharded_backup_artifacts = completed.artifacts.map((f: any) => ({
        name: f.name,
        size: f.size,
      }));
    });
  }
  await check("服务重启持久化与本地重置范围", async () => {
    await service.close();
    await service.start();
    http = new HttpClient(service.url);
    await http.call("POST", "/api/auth/login", {
      username: "acceptance-admin",
      password: credentials!.password,
    });
    assert(
      (await http.call("GET", "/api/connections")).connections.length >= 2,
    );
    const challenge = await http.call("GET", "/api/auth/reset-challenge");
    await http.call(
      "POST",
      "/api/auth/reset",
      { challenge: challenge.challenge, confirmation: "wrong" },
      422,
    );
    const reset = await http.call("POST", "/api/auth/reset", {
      challenge: challenge.challenge,
      confirmation: "RESET DBForester",
    });
    assert.equal(reset.initialized, false);
    assert.equal(await db.collection("types").countDocuments(), 1);
    assert.equal(
      (await http.call("GET", "/api/auth/status")).initialized,
      false,
    );
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await service.close().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
  metrics.server_peak_rss_bytes = service.peakRss;
  if (service.desktop) metrics.electron_peak_working_set_bytes = service.electronPeakWorkingSet;
  await fixtures.close();
  await fs.writeFile(
    path.join(directory, "results.json"),
    JSON.stringify(
      {
        status: process.exitCode ? "failed" : "passed",
        metrics,
        results,
        service_log: service.logs,
      },
      null,
      2,
    ),
  );
  console.log("验收记录：" + directory);
}
