import { responseFor } from '../../src/shared/confirmation.js';
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { MongoClient, type Document } from "mongodb";
import {
  directories,
  Fixtures,
  Service,
  HttpClient,
  port,
  root,
  createConnection,
  connectionPath,
  execute,
  terminal,
  delay,
} from "./harness.js";
const directory = path.join(
  root,
  "artifacts/typescript-rebuild",
  "edges-" + Date.now(),
);
await fs.mkdir(directory, { recursive: true });
const binaries = await directories(),
  fixtures = new Fixtures(path.join(directory, "mongo"), binaries.mongo);
const service = new Service(
  path.join(directory, "instance"),
  path.join(directory, "tools-not-installed"),
  await port(),
);
const records: Document[] = [];
async function check(name: string, run: () => Promise<void>) {
  const start = performance.now();
  try {
    await run();
    records.push({
      name,
      status: "passed",
      milliseconds: performance.now() - start,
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
try {
  const mongo = await fixtures.standalone();
  await service.start();
  let http = new HttpClient(service.url);
  const login = await service.setup(http),
    cid = await createConnection(http, mongo.uri, "edges"),
    other = await createConnection(http, mongo.uri, "other"),
    base = connectionPath(cid);
  const idle = await http.call("POST", base + "/contexts", {
      kind: "session",
      database: "edges",
    }),
    idleSince = Date.now();
  await check("连接排序冲突检查、编辑、删除与重启保留", async () => {
    const list = await http.call("GET", "/api/connections");
    await http.call("PUT", "/api/connections/order", {
      connection_ids: [other, cid],
      revision: list.order_revision,
    });
    await http.call(
      "PUT",
      "/api/connections/order",
      { connection_ids: [cid, other], revision: list.order_revision },
      409,
    );
    assert.deepEqual(
      (await http.call("GET", "/api/connections")).connections.map(
        (r: Document) => r.id,
      ),
      [other, cid],
    );
    await http.call("PUT", connectionPath(other), {
      name: "renamed", revision: list.connections.find((row: Document) => row.id === other).updated_at,
      read_only: true,
    });
    assert.equal(
      (await http.call("GET", "/api/connections")).connections[0].read_only,
      true,
    );
    await http.call("DELETE", connectionPath(other), {});
    assert.equal(
      (await http.call("GET", "/api/connections")).connections.length,
      1,
    );
  });
  await check("数据库集合与文档修改、重命名及索引删除", async () => {
    await execute(http, cid, "edges", { create: "records" });
    await execute(http, cid, "edges", {
      insert: "records",
      documents: [{ _id: 1, name: "before" }],
    });
    await execute(http, cid, "edges", {
      update: "records",
      updates: [{ q: { _id: 1 }, u: { $set: { name: "after" } } }],
    });
    await execute(http, cid, "edges", {
      createIndexes: "records",
      indexes: [{ key: { name: 1 }, name: "name_1" }],
    });
    await execute(http, cid, "edges", {
      dropIndexes: "records",
      index: "name_1",
    });
    await execute(http, cid, "admin", {
      renameCollection: "edges.records",
      to: "edges.renamed",
    });
    assert.equal(
      (await mongo.client
        .db("edges")
        .collection("renamed")
        .findOne({ _id: 1 } as Document))!.name,
      "after",
    );
    await execute(http, cid, "edges", {
      delete: "renamed",
      deletes: [{ q: { _id: 1 }, limit: 1 }],
    });
    assert.equal(
      await mongo.client.db("edges").collection("renamed").countDocuments(),
      0,
    );
    await execute(http, cid, "edges", { drop: "renamed" });
    assert.equal(
      (await mongo.client.db("edges").listCollections().toArray()).length,
      0,
    );
  });
  await check("MongoDB 单账号角色增减、独立改密与删除", async () => {
    await execute(http, cid, "edges", {
      createRole: "reader",
      roles: [{ role: "read", db: "edges" }],
      privileges: [],
    });
    await execute(http, cid, "edges", {
      createUser: "account",
      pwd: "Initial-password-123",
      roles: [{ role: "reader", db: "edges" }],
    });
    await execute(http, cid, "edges", {
      grantRolesToUser: "account",
      roles: [{ role: "readWrite", db: "edges" }],
    });
    await execute(http, cid, "edges", {
      revokeRolesFromUser: "account",
      roles: [{ role: "reader", db: "edges" }],
    });
    await execute(http, cid, "edges", {
      updateUser: "account",
      pwd: "Changed-password-123",
    });
    const user = (
      await mongo.client.db("edges").command({ usersInfo: "account" })
    ).users[0];
    assert.deepEqual(user.roles, [{ role: "readWrite", db: "edges" }]);
    const uri = (password: string) =>
      mongo.uri
        .replace(/\/\/[^@]+@/, "//account:" + password + "@")
        .replace("authSource=admin", "authSource=edges");
    const old = new MongoClient(uri("Initial-password-123"), {
      serverSelectionTimeoutMS: 2000,
    });
    try {
      await assert.rejects(old.connect());
    } finally {
      await old.close();
    }
    const current = new MongoClient(uri("Changed-password-123"));
    try {
      await current.connect();
      await current
        .db("edges")
        .collection("account_write")
        .insertOne({ ok: true });
    } finally {
      await current.close();
    }
    await execute(http, cid, "edges", { dropUser: "account" });
    await execute(http, cid, "edges", { dropRole: "reader" });
    assert.equal(
      (await mongo.client.db("edges").command({ usersInfo: "account" })).users
        .length,
      0,
    );
  });
  await check("上下文归属、退出清理及来源校验", async () => {
    const context = await http.call("POST", base + "/contexts", {
      database: "edges",
      kind: "session",
    });
    const member = await http.call("POST", "/api/members", {
      username: "reader",
      password: "Reader-password-123",
    });
    await http.call("PUT", base + "/grants", {
      user_id: member.member.id,
      role: "reader",
    });
    const reader = new HttpClient(service.url);
    await reader.call("POST", "/api/auth/login", {
      username: "reader",
      password: "Reader-password-123",
    });
    await reader.call(
      "POST",
      base + "/contexts/" + context.context_id + "/action",
      { action: "close" },
      404,
    );
    const untrusted = await http.call(
      "GET",
      "/api/auth/reset-status",
      undefined,
      200,
      { "X-Forwarded-For": "127.0.0.1" },
    );
    assert.equal(untrusted.allowed, false);
    await http.call(
      "POST",
      base + "/execute",
      { database: "edges", command: { ping: 1 } },
      403,
      { Origin: "https://untrusted.example" },
    );
    // Use the reader's logout to exercise cleanup without touching the admin's idle session.
    const own = await reader.call("POST", base + "/contexts", {
      database: "edges",
      kind: "session",
    });
    await reader.call("POST", "/api/auth/logout", {});
    await reader.call("POST", "/api/auth/login", {
      username: "reader",
      password: "Reader-password-123",
    });
    await reader.call(
      "POST",
      base + "/contexts/" + own.context_id + "/action",
      { action: "close" },
      404,
    );
    await http.call(
      "POST",
      base + "/contexts/" + context.context_id + "/action",
      { action: "close" },
    );
  });
  const absentTools = async () => {
    const status = await http.call("GET", "/api/tools?refresh=true");
    assert.equal(status.tools.length, 8);
    assert(status.tools.every((t: Document) => !t.available));
    const response = await http.call(
      "POST",
      base + "/jobs",
      {
        tool: "mongodump",
        database: "edges",
        options: {},
      },
      503,
    );
    assert.equal(response.error.code, "TOOL_UNAVAILABLE");
    await execute(http, cid, "edges", { find: "account_write" });
    assert.equal(
      await mongo.client
        .db("edges")
        .collection("account_write")
        .countDocuments(),
      1,
    );
  };
  await check("缺少官方工具时保留普通数据库操作", () =>
    service.desktop ? service.desktop.withUnavailableTools(absentTools) : absentTools());
  await check("角色契约校验与任务核对保持当前分组名称", async () => {
    const groupBase = base + "/principal-groups";
    await http.call(
      "POST",
      groupBase + "/plans",
      { action: "create", group: { db: "admin", role: "invalid" }, roles: [null] },
      422,
    );
    const create = await http.call("POST", groupBase + "/plans", {
      action: "create",
      group: { db: "admin", role: "read_edges" },
      display_name: "before",
      roles: [{ db: "edges", role: "read" }],
    });
    const submitted = await http.call(
      "POST",
      groupBase + "/plans/" + create.id + "/execute",
      { confirmation: responseFor(create.requirement,create.requirement.expected) },
    );
    const finished = await terminal(http, cid, submitted.id, true),
      group = { db: "admin", role: finished.plan.group.role };
    const update = await http.call("POST", groupBase + "/plans", {
      action: "update",
      group, display_name: "after",
    });
    const changed = await http.call(
      "POST",
      groupBase + "/plans/" + update.id + "/execute",
      { confirmation: responseFor(update.requirement,update.requirement.expected) },
    );
    assert.equal(
      (await terminal(http, cid, changed.id, true)).state,
      "verified",
    );
    await http.call(
      "POST",
      groupBase + "/jobs/" + submitted.id + "/recheck",
      {},
    );
    assert.equal(
      (await http.call("GET", groupBase)).groups.find(
        (g: Document) => g.db === group.db && g.role === group.role,
      ).display_name,
      "after",
    );
  });
  console.log("等待真实的五分钟上下文闲置超时，不修改服务时钟。");
  await check("上下文五分钟闲置过期和回收", async () => {
    await delay(Math.max(0, 330000 - (Date.now() - idleSince)));
    await http.call(
      "POST",
      base + "/contexts/" + idle.context_id + "/action",
      { action: "refresh" },
      404,
    );
  });
  await service.close();
  await service.start();
  http = new HttpClient(service.url);
  await http.call("POST", "/api/auth/login", {
    username: "acceptance-admin",
    password: login.password,
  });
  assert.equal(
    (await http.call("GET", "/api/connections")).connections[0].id,
    cid,
  );
} catch (error) {
  process.exitCode = 1;
  console.error(error);
} finally {
  await service.close().catch(() => {});
  await fixtures.close();
  await fs.writeFile(
    path.join(directory, "edge-results.json"),
    JSON.stringify(
      {
        status: process.exitCode ? "failed" : "passed",
        environment: process.platform + "-" + process.arch,
        records,
      },
      null,
      2,
    ),
  );
  console.log("验收记录：" + directory);
}
