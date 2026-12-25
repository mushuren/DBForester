import { sessionCookie } from "../shared/brand.js";
import { previewCommand, validPreview } from "../shared/preview.js";
import { communicationLimit } from "../core/connections.js";
import { readCount, validateCount } from "../core/match-count.js";
import { id, runtimeRevision, type AuditFields } from "../core/store.js";
import { Type } from "@sinclair/typebox";
import { changesAuthorization } from "../shared/permissions.js";
import { commandClass } from "../shared/command-timeouts.js";
import type { FastifyRequest, FastifyReply } from "fastify";
import { BSON, GridFSBucket, MongoOperationTimeoutError, MongoServerError, type Document, type ObjectId } from "mongodb";
import { pipeline } from "node:stream/promises";
import type { Application } from "../core/application.js";
import { AppError, classify } from "../core/errors.js";
import { encode, decode } from "../core/serialization.js";
import { tokenHash } from "../core/security.js";
import { commandReview, fileReview, transactionReview } from '../shared/confirmation.js';
import { requireConfirmation } from '../core/confirmation.js';
import { actionsOn, hasDatabaseGrant } from "../core/permission-probe.js";
import { can, permissionReport, readCapabilities, transactionSupport, validateTargets } from "../core/permission-report.js";
import { requireDeployment, topology } from "../core/deployment.js";
import type { WriteTicket } from "../core/operations.js";
import { catalog, commandEntry } from "../core/catalog.js";
import { authorizeCommand, writesPipeline } from "../core/policy.js";
import { Text, OperationId, ConfirmationSchema, ExecutionSchema, ContextSchema } from "../shared/contracts.js";
import { waitingSignal, actor, access, download, type Http } from "./http.js";
// Only record collection names from known namespace arguments, never command bodies.
const auditedCollections = new Set([
  "find","aggregate","count","distinct","insert","update","delete","findAndModify",
  "create","drop","createIndexes","dropIndexes","listIndexes","collStats","collMod",
]);
function affectedCount(name: string, result?: Document): number | undefined {
  if (!result || !["insert","update","delete"].includes(name)) return;
  const value = name === "update" ? result.nModified : result.n;
  const count = Number(value?.$numberInt ?? value?.$numberLong ?? value?.$numberDouble ?? value);
  if (value == null || !Number.isSafeInteger(count) || count < 0) return;
  const added = name === "update" && Array.isArray(result.upserted) ? result.upserted.length : 0;
  if (Number.isSafeInteger(count + added)) return count + added;
}
const Params = Type.Object({ connection_id: Text });
const GridQuery = Type.Object(
  {
    database: Text,
    bucket: Type.Optional(Text),
    operation_id: Type.Optional(OperationId),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000000 })),
  },
  { additionalProperties: false },
);
export function databaseRoutes(http: Http, app: Application) {
  const { connections, store } = app;
  const targets = app.targets;
  // Metadata is database work too. Local context and receipt lookups stay
  // outside this queue so an overloaded deployment cannot hide its own status.
  function resource<T>(request: FastifyRequest, reply: FastifyReply, cid: string, database: string,
    command: string, read: (signal: AbortSignal) => Promise<T>) {
    const { connection } = access(app, request, cid);
    const signal = waitingSignal(reply);
    return app.operations.query(actor(request).id, connection, database, command, () => {
      const current = store.access(app.auth.session(request.cookies[sessionCookie]).member, cid);
      if (runtimeRevision(current.connection) !== runtimeRevision(connection))
        throw new AppError(409, "CONNECTION_CHANGED", "连接已变化，请重新加载资源。");
      return read(signal);
    }, 0, signal);
  }

  http.get("/api/connections/:connection_id/document-target", {
    schema: { params:Params, querystring:Type.Object({
      database: Text, collection: Text, revision: Type.Optional(Text),
    },{additionalProperties:false}) },
  }, async (request,reply) => {
    const { connection } = access(app, request, request.params.connection_id);
    const { database,collection,revision } = request.query;
    reply.header("Cache-Control","no-store");
    return targets.open(connection,database,collection,revision);
  });
  http.get("/api/catalog", async (request) => {
    actor(request);
    return { commands: catalog };
  });
  http.get("/api/connections/:connection_id/permissions", {
    schema: { params: Params, querystring: Type.Object({
      database: Type.Optional(Text), collection: Type.Optional(Text), node: Type.Optional(Text),
      targets: Type.Optional(Type.String({maxLength: 8192})), refresh: Type.Optional(Type.Boolean()),
    }, {additionalProperties:false}) },
  }, async (request, reply) => {
    const cid = request.params.connection_id;
    const { database = "", collection = "", node, refresh = false } = request.query;
    const { connection } = access(app, request, cid);
    const key = { cid, revision:runtimeRevision(connection), node };
    const targets = validateTargets(request.query.targets);
    reply.header("Cache-Control", "private, no-store");
    return resource(request, reply, cid, database || "admin", "connectionStatus", async () => {
      const client = await connections.get(cid, node);
      const probe = await connections.permissions.detect(client, key, refresh);
      const caps = await connections.capabilities.get(key, refresh, () => readCapabilities(client, probe))
        .catch(() => undefined);
      // Resolve the current login again after I/O, including any demotion or revocation.
      const member = app.auth.session(request.cookies[sessionCookie]).member;
      const current = store.access(member, cid);
      if (runtimeRevision(current.connection) !== key.revision)
        throw new AppError(409, "CONNECTION_CHANGED", "连接已变化，请重新检测权限。");
      const remaining = connections.permissions.remaining(key, probe);
      if (!remaining)
        throw new AppError(409, "PERMISSION_CHANGED", "权限已变化，请重新检测。");
      return { ...permissionReport(key, member, current.role, !!current.connection.read_only,
        probe, caps, { database, collection }, targets), cache_for_ms:remaining };
    });
  });
  http.post(
    "/api/connections/:connection_id/test",
    { schema: { params: Params } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      return resource(request, reply, cid, "admin", "hello", async () => {
        const client = await connections.get(cid),
          hello = await client.db("admin").command({ hello: 1 }),
          info = await client.db("admin").command({ buildInfo: 1 });
        connections.invalidateAuthorization(cid);
        return {
          ok: true,
          version: info.version,
          topology: topology(hello),
          hello: encode(hello),
        };
      });
    },
  );
  http.get(
    "/api/connections/:connection_id/overview",
    { schema: { params: Params } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      return resource(request, reply, cid, "admin", "serverStatus", async () => {
        const client = await connections.get(cid),
          result: Document = {};
        const key = {cid, revision:runtimeRevision(access(app, request, cid).connection)};
        const probe = await connections.permissions.detect(client, key);
        const metrics = probe.status !== "confirmed" || can(probe.authorization, "serverStatus");
        if (!metrics) result.serverStatus = {unavailable:true,
          reason:"当前账号无法查看服务器运行指标，需要 serverStatus 权限。"};
        for (const name of metrics ? ["hello", "buildInfo", "serverStatus"] : ["hello","buildInfo"])
          try {
            result[name] = encode(
              await client
                .db("admin")
                .command({ [name]: 1 }, { timeoutMS: 5000 }),
            );
          } catch (error) {
            if (error instanceof MongoServerError && Number(error.code) === 13) connections.invalidateAuthorization(cid);
            result[name] = {
              unavailable: true,
              reason: "当前权限或部署不支持此项信息。",
            };
          }
        return result;
      });
    },
  );
  http.get(
    "/api/connections/:connection_id/capabilities",
    { schema: { params: Params, querystring: Type.Object({ node: Type.Optional(Text) }, { additionalProperties: false }) } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      return resource(request, reply, cid, "admin", "listCommands", async () => {
        const node = request.query.node;
        const key = {cid, revision:runtimeRevision(access(app, request, cid).connection), node};
        const client = await connections.get(cid, node);
        const probe = await connections.permissions.detect(client, key);
        return connections.capabilities.get(key, true, () => readCapabilities(client, probe));
      });
    },
  );
  http.get(
    "/api/connections/:connection_id/databases",
    { schema: { params: Params } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      return resource(request, reply, cid, "admin", "listDatabases", async () => {
        const client = await connections.get(cid);
        const key = {cid, revision:runtimeRevision(access(app, request, cid).connection)};
        const probe = await connections.permissions.detect(client, key);
        const { databases } = await client.db("admin").command({
          listDatabases: 1, authorizedDatabases: true, nameOnly: true,
        });
        const rows = databases.map((row: Document) => {
          if (probe.status !== "confirmed") return row;
          const actions = actionsOn(probe.authorization, {db:row.name,collection:""});
          return actions.has("dbStats") || actions.has("anyAction") ? row : {...row, stats_allowed:false};
        });
        return { databases:encode(rows) };
      });
    },
  );
  http.get(
    "/api/connections/:connection_id/databases/:database/stats",
    {
      schema: { params: Type.Object({ connection_id: Text, database: Text }) },
    },
    async (request, reply) => {
      const { connection_id: cid, database } = request.params;
      return resource(request, reply, cid, database, "dbStats", async disconnected => {
        const signal = AbortSignal.any([disconnected, AbortSignal.timeout(6000)]);
        const client = await connections.get(cid);
        try {
          signal.throwIfAborted();
          const { collections, objects, storageSize, indexSize } = await client
            .db(database)
            .command({ dbStats: 1, maxTimeMS: 5000 }, { signal, promoteLongs: false });
          return encode({ collections, objects, storageSize, indexSize });
        } catch (error) {
          if (disconnected.aborted) return;
          if (signal.aborted || error instanceof MongoOperationTimeoutError ||
              (error instanceof MongoServerError && error.code === 50)) {
            throw new AppError(504, "DATABASE_STATS_TIMEOUT", "统计超时");
          }
          throw error;
        }
      });
    },
  );
  http.get(
    "/api/connections/:connection_id/databases/:database/collections",
    {
      schema: { params: Type.Object({ connection_id: Text, database: Text }),
        querystring: Type.Object({
          names_only: Type.Optional(Type.Boolean()),
          search: Type.Optional(Type.String({ maxLength: 255, pattern: "^[^\\u0000]*$" })),
        }, { additionalProperties:false }),
      },
    },
    async (request, reply) => {
      const { connection_id: cid, database } = request.params;
      const { names_only = false, search = "" } = request.query;
      // Search only by literal name in the requested database. Never accept a user regex.
      const filter = search ? { name: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") } : {};
      return resource(request, reply, cid, database, "listCollections", async signal => {
        const client = await connections.get(cid);
        const key = {cid, revision:runtimeRevision(access(app, request, cid).connection)};
        const probe = await connections.permissions.detect(client, key);
        const actions = probe.status === "confirmed" && actionsOn(probe.authorization, {db:database,collection:""});
        if (probe.status === "confirmed" && !hasDatabaseGrant(probe.authorization, database))
          return { collections:[], has_more:false, names_only:true, restricted:true };
        const limited = !!actions && !actions.has("listCollections") && !actions.has("anyAction");
        async function list(namesOnly: boolean) {
          const db = client.db(database);
          const cursor = namesOnly
            ? db.listCollections(filter, { nameOnly:true, authorizedCollections:true })
            : db.listCollections(filter, { nameOnly:false });
          const rows = [];
          try {
            for await (const row of cursor) {
              signal.throwIfAborted();
              rows.push(namesOnly ? { name:row.name, type:row.type } : row);
              if (rows.length >= 10000) break;
            }
          } finally {
            await cursor.close();
          }
          return { collections:encode(rows), has_more:rows.length === 10000, names_only:namesOnly };
        }
        const namesOnly = names_only || limited || !!search;
        try { return await list(namesOnly); }
        catch (error) {
          // A stale or unavailable probe may miss a revocation. Only retry this
          // read, and only with MongoDB's restricted name listing.
          if (namesOnly || !(error instanceof MongoServerError) || Number(error.code) !== 13) throw error;
          connections.invalidateAuthorization(cid);
          return list(true);
        }
      });
    },
  );
  http.post(
    "/api/connections/:connection_id/execute",
    { schema: { params: Params, body: ExecutionSchema } },
    async (request, reply) => {
      const signal = waitingSignal(reply);
      const cid = request.params.connection_id,
        member = actor(request),
        { connection, role } = access(app, request, cid),
        body = request.body,
        command = decode(body.command);
      if (body.connection_revision !== undefined && body.connection_revision !== runtimeRevision(connection))
        throw new AppError(409, "CONNECTION_CHANGED", "连接配置已变化，请重新核对查询目标。");
      const { name, read } = authorizeCommand(
        role,
        connection,
        command,
        body.mode ?? "operation",
      );
      if (body.document_preview && (!read || !validPreview(body)))
        throw new AppError(422, "INVALID_PREVIEW", "请重新核对文档预览目标和读取范围。");
      if (body.match_count) validateCount(body, command, read);
      requireConfirmation(commandReview(connection, body), body.confirmation);
      const audit: AuditFields = {
        transaction_id: app.engine.transactionId(member.id, cid, body.context_id),
        collection_name: auditedCollections.has(name) && typeof command[name] === "string" ? command[name] : undefined,
      };
      let outcome = "failed";
      const checkAccess = () => {
        app.commands.beforeDispatch(signal);
        const current = store.access(
          app.auth.session(request.cookies[sessionCookie]).member,
          cid,
        );
        authorizeCommand(
          current.role,
          current.connection,
          command,
          body.mode ?? "operation",
        );
        if (current.role !== role)
          throw new AppError(409, "PERMISSION_CHANGED", "权限已变化，请重新核对。");
        if (runtimeRevision(current.connection) !== runtimeRevision(connection))
          throw new AppError(409, "CONNECTION_CHANGED", "连接已经变化，请重新确认后执行。");
      };
      const execute = async (ticket?: WriteTicket) => {
        checkAccess();
        const purpose = body.context_id || name === "startSession" ? "session" : commandClass(name, read, command.pipeline);
        const client = await connections.get(cid, body.node, purpose);
        await requireDeployment(client, command);
        if (!read) {
          checkAccess();
          await app.groups.guard(cid, body.database, command, client);
        }
        // A preview is a cancellable, bounded single batch. It never allocates a
        // workbench cursor, even if the first batch exceeds the UI byte budget.
        if (body.document_preview) {
          checkAccess();
          const {cursor} = await client.db(body.database).command({
            ...previewCommand(command.find), maxTimeMS: communicationLimit(client, "query"),
          }, {signal, promoteValues:false, promoteLongs:false, bsonRegExp:true});
          checkAccess();
          if (String(cursor?.id) !== "0" || !Array.isArray(cursor.firstBatch) || cursor.firstBatch.length > 25)
            throw new AppError(502, "PREVIEW_INCOMPLETE", "未取得有效的预览结果。");
          let bytes = 128;
          const documents: Document[] = [];
          for (const item of cursor.firstBatch) {
            bytes += BSON.calculateObjectSize({value:item});
            if (bytes > app.engine.maxPageBytes) {
              if (!documents.length) throw new AppError(413, "DOCUMENT_TOO_LARGE", "单个文档超过预览限制，请使用字段投影查询。");
              break;
            }
            documents.push(item);
          }
          outcome = "succeeded";
          return {result:{documents:encode(documents), has_more:false}};
        }
        const result = await app.engine.execute(
          client,
          member.id,
          cid,
          body.database,
          command,
          body.context_id,
          checkAccess,
          tokenHash(request.cookies[sessionCookie]!),
          ticket,
        );
        if (name === "find" && body.target_revision) checkAccess();
        outcome = result.outcome ?? "succeeded";
        if (!read && outcome === "succeeded" && /Role/.test(name)) app.groups.roleChanged(connection, body.database, command);
        audit.affected_count = affectedCount(name, result.result);
        return result;
      };
      // A slow optional count must not hold the structural lock while a user
      // proceeds with a confirmed write. Discard it if the namespace changed.
      const count = async () => {
        const verify = async () => {
          await targets.open(connection, body.database, command.aggregate, body.target_revision);
          checkAccess();
        };
        await verify();
        const client = await connections.get(cid);
        checkAccess();
        const result = await readCount(client, body.database, command, signal);
        await verify();
        outcome = "succeeded";
        return result;
      };
      const dispatch = (ticket?: WriteTicket) => body.match_count ? count() : /User|Role/.test(name)
        ? app.groups.locks.run(cid, () => execute(ticket))
        : targets.run(connection, body.database, name, command, body.target_revision, () => execute(ticket));
      const entry = commandEntry(name);
      const decision = name === "commitTransaction" || name === "abortTransaction";
      const tracked = !read && (entry?.status === "supported" || decision);
      const operationId = body.operation_id ?? id();
      const run = async () => {
        try {
          const cursor = name === "getMore" ? app.engine.cursorInfo(member.id, cid, body.context_id) : undefined;
          if (read || name === "refreshSessions" || (name === "getMore" && !cursor?.hasWriteReceipt))
            return await app.operations.query(member.id, connection, cursor?.database ?? body.database,
              name, dispatch, BSON.calculateObjectSize(command), signal);
          if (!tracked) return await app.commands.run(cid, dispatch, BSON.calculateObjectSize(command), signal);
          return await app.operations.run({
            actor: member.id, connection, command, database: body.database, node: body.node,
            operationId, receipt: !!body.operation_id, signal, transaction: audit.transaction_id, context: body.context_id,
            collection: audit.collection_name, editorInsert: !!body.target_revision && body.mode !== "command",
          }, dispatch);
        } catch (error) {
          const issue = classify(error, !read);
          outcome = issue.outcome;
          // A background job may have already returned a pending receipt to HTTP.
          if (issue.code === "MONGODB_ERROR" && issue.status === 403) connections.invalidateAuthorization(cid);
          if (issue.code === "WRITE_INCOMPLETE" && outcome === "partial" && name !== "update")
            audit.affected_count = affectedCount(name, (issue.details as Document)?.counts);
          throw issue;
        } finally {
          if (changesAuthorization(name)) connections.invalidateAuthorization(cid, "deployment");
          store.audit(member.id, cid, name, body.database, outcome, audit);
        }
      };
      const job = run();
      // A cursor or session must retain its original response and ownership. Its
      // live progress remains visible, without copying results to disk.
      if (!tracked || body.context_id || name === "bulkWrite" || name === "aggregate") return job;
      return app.commands.respond(job, () => {
        const pending = app.operations.background(operationId);
        reply.status(202);
        return pending;
      });
    },
  );
  http.get(
    "/api/connections/:connection_id/contexts",
    { schema: { params: Params } },
    async request => {
      const cid = request.params.connection_id;
      access(app, request, cid);
      return { contexts: app.engine.status(actor(request).id, cid) };
    },
  );
  http.post(
    "/api/connections/:connection_id/contexts",
    { schema: { params: Params, body: ContextSchema } },
    async (request, reply) => {
      const cid = request.params.connection_id,
        member = actor(request),
        { connection, role } = access(app, request, cid),
        body = request.body;
      if (
        body.kind === "transaction" &&
        (role === "reader" || connection.read_only)
      )
        throw new AppError(403, "READ_ONLY", "当前连接没有事务写入权限。");
      if (writesPipeline(body.pipeline))
        throw new AppError(
          422,
          "STREAM_PIPELINE",
          "订阅管道不能包含写入阶段。",
        );
      const signal = waitingSignal(reply);
      const operation = body.kind === "cursor" ? body.pipeline?.length ? "aggregate" : "find"
        : body.kind === "change_stream" ? "watch" : "startSession";
      return app.operations.query(member.id, connection, body.database, operation, async () => {
        const purpose = body.kind === "session" || body.kind === "transaction" ? "session" : "query";
        const client = await connections.get(cid, body.node, purpose);
        // Connecting can yield while an administrator revokes access or replaces credentials.
        const current = store.access(app.auth.session(request.cookies[sessionCookie]).member, cid);
        if (runtimeRevision(current.connection) !== runtimeRevision(connection))
          throw new AppError(409, "CONNECTION_CHANGED", "连接已经变化，请重新创建上下文。");
        if (body.kind === "transaction" && (current.role === "reader" || current.connection.read_only))
          throw new AppError(403, "READ_ONLY", "当前连接没有事务写入权限。");
        if (body.kind === "transaction") {
          const hello = await client.db("admin").command({ hello:1 }, {timeoutMS:5000}).catch(() => {
            throw new AppError(503, "TRANSACTION_CAPABILITY_UNKNOWN", "暂时无法核对事务支持情况，请重试。");
          });
          const support = transactionSupport(hello);
          if (!support.supported)
            throw new AppError(422, "TRANSACTION_UNSUPPORTED", support.reason!);
          const latest = store.access(app.auth.session(request.cookies[sessionCookie]).member, cid);
          if (runtimeRevision(latest.connection) !== runtimeRevision(connection) || latest.role !== current.role || latest.connection.read_only)
            throw new AppError(409, "CONNECTION_CHANGED", "连接或权限已变化，请重新创建事务。");
        }
        app.commands.beforeDispatch(signal);
        return app.engine.create(
          client,
          member.id,
          cid,
          body.database,
          body.kind as "session" | "transaction" | "cursor" | "change_stream",
          body.collection,
          decode({ pipeline: body.pipeline ?? [] }).pipeline,
          tokenHash(request.cookies[sessionCookie]!),
        );
      }, BSON.calculateObjectSize(body), signal);
    },
  );
  http.post(
    "/api/connections/:connection_id/contexts/:context_id/action",
    {
      schema: {
        params: Type.Object({ connection_id: Text, context_id: Text }),
        body: Type.Object(
          {
            confirmation: Type.Optional(ConfirmationSchema),
            operation_id: Type.Optional(OperationId),
            action: Type.Union(
              [
                "next",
                "close",
                "close_cursor",
                "refresh",
                "commit",
                "abort",
              ].map((v) => Type.Literal(v)),
            ),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request, reply) => {
      const { connection_id: cid, context_id } = request.params,
        member = actor(request),
        { connection, role } = access(app, request, cid),
        action = request.body.action;
      if (action === "commit" && (role === "reader" || connection.read_only))
        throw new AppError(403, "READ_ONLY", "当前连接没有提交事务的权限。");
      if (action === 'commit' || action === 'abort' || (action === 'close' &&
          app.engine.status(member.id, cid).some(ctx => ctx.id === context_id && ctx.kind === 'transaction')))
        requireConfirmation(transactionReview(connection,context_id,action), request.body.confirmation);
      const checkAccess = () => {
        const current = store.access(
          app.auth.session(request.cookies[sessionCookie]).member,
          cid,
        );
        if (action === "commit" && (current.role === "reader" || current.connection.read_only))
          throw new AppError(403, "READ_ONLY", "当前连接没有提交事务的权限。");
        if (runtimeRevision(current.connection) !== runtimeRevision(connection))
          throw new AppError(409, "CONNECTION_CHANGED", "连接已经变化，请重新创建上下文。");
      };
      const signal = waitingSignal(reply);
      const audit = { transaction_id: app.engine.transactionId(member.id, cid, context_id) };
      try {
        const execute = async (ticket?: WriteTicket) => {
          checkAccess();
          return app.engine.action(member.id, cid, context_id, action, checkAccess, ticket);
        };
        const cursor = app.engine.cursorInfo(member.id, cid, context_id);
        let result: Document;
        if (action === "commit" || action === "abort") {
          result = await app.operations.run({
            actor: member.id, connection, context: context_id, transaction: audit.transaction_id,
            operationId: request.body.operation_id, signal, database: "admin", command: { [action + "Transaction"]: 1 },
          }, execute);
        } else if (action === "refresh" || (action === "next" && !cursor?.hasWriteReceipt)) {
          result = await app.operations.query(member.id, connection, cursor?.database ?? "admin",
            action === "next" ? "getMore" : "refreshSessions", execute, 0, signal);
        } else {
          result = await app.commands.run(cid, execute, 0, signal);
        }
        store.audit(
          member.id,
          cid,
          "context." + action,
          null,
          result.outcome ?? "succeeded",
          audit,
        );
        return result;
      } catch (error) {
        const issue = classify(error, action === "commit");
        store.audit(member.id, cid, "context." + action, null, issue.outcome, audit);
        throw issue;
      }
    },
  );
  // GridFS lookup and multipart parsing may outlive the original session or grant.
  function recheckFileTarget(request: FastifyRequest, cid: string, revision: number, role: string) {
    const current = store.access(app.auth.session(request.cookies[sessionCookie]).member, cid, "editor");
    if (current.role !== role || current.connection.read_only || runtimeRevision(current.connection) !== revision)
      throw new AppError(409, "CONNECTION_CHANGED", "连接或权限已变化，请重新核对文件。");
    return current.connection;
  }
  const bucket = async (cid: string, database: string, name = "fs", write = false) => {
    if ((database + name).includes("\0"))
      throw new AppError(422, "GRIDFS_BUCKET", "数据库或 Bucket 名称无效。");
    return new GridFSBucket((await connections.get(cid, undefined, write ? "write" : "query")).db(database), {
      bucketName: name,
    });
  };
  http.get(
    "/api/connections/:connection_id/gridfs",
    { schema: { params: Params, querystring: GridQuery } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      return resource(request, reply, cid, request.query.database, "gridfs.list", async () => {
        const q = request.query,
          fs = await bucket(cid, q.database, q.bucket);
        const files = await fs
          .find()
          .sort({ _id: 1 })
          .skip(q.offset ?? 0)
          .limit(101)
          .toArray();
        return {
          files: encode(files.slice(0, 100)),
          offset: q.offset ?? 0,
          limit: 100,
          has_more: files.length > 100,
        };
      });
    },
  );
  http.post(
    "/api/connections/:connection_id/gridfs",
    { schema: { params: Params, querystring: GridQuery } },
    async (request, reply) => {
      const cid = request.params.connection_id,
        member = actor(request),
        { connection, role } = access(app, request, cid, "editor");
      if (connection.read_only)
        throw new AppError(403, "READ_ONLY", "连接已设置为只读。");
      const file = await request.file();
      if (!file) throw new AppError(422, "UPLOAD_REQUIRED", "请选择文件。");
      const q = request.query;
      const target = request.headers['x-confirmation-target'];
      const rule = fileReview(connection, q.database, q.bucket ?? 'fs', file.filename);
      const proof = typeof target === 'string' && request.headers['x-confirmation-kind'] === 'click'
        ? { kind:'click' as const, target } : undefined;
      try {
        requireConfirmation(rule, proof);
        recheckFileTarget(request, cid, runtimeRevision(connection), role);
        return await app.operations.run({
          actor: member.id, connection, operationId: q.operation_id, signal: waitingSignal(reply), database: q.database,
          command: { "gridfs.upload": q.bucket ?? "fs", filename: file.filename }, collection: q.bucket ?? "fs",
        }, async ticket => {
          const fs = await bucket(cid, q.database, q.bucket, true);
          recheckFileTarget(request, cid, runtimeRevision(connection), role);
          ticket.start();
          const upload = fs.openUploadStream(file.filename, { metadata: { contentType: file.mimetype } });
          await pipeline(file.file, upload);
          if (file.file.truncated) {
            await fs.delete(upload.id);
            throw new AppError(413, "FILE_TOO_LARGE", "文件超过上传限制。");
          }
          store.audit(member.id, cid, "gridfs.upload", q.database);
          return { id: encode(upload.id), filename: file.filename };
        });
      } catch (error) {
        // A lost acknowledgement can follow a completed file. Never delete on an ambiguous error.
        file.file.resume();
        throw error;
      }
    },
  );
  const FileParams = Type.Object({
    connection_id: Text,
    file_id: Type.String({ minLength: 1, maxLength: 4096 }),
  });
  const fileId = (value: string) => {
    try {
      return decode({ id: JSON.parse(value) }).id as ObjectId;
    } catch {
      throw new AppError(422, "FILE_ID", "文件 ID 必须使用 Extended JSON。");
    }
  };
  http.get(
    "/api/connections/:connection_id/gridfs/:file_id",
    { schema: { params: FileParams, querystring: GridQuery } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      const q = request.query;
      const { fs, fid, file } = await resource(request, reply, cid, q.database, "gridfs.lookup", async () => {
        const fs = await bucket(cid, q.database, q.bucket);
        const fid = fileId(request.params.file_id);
        return { fs, fid, file: await fs.find({ _id: fid }).next() };
      });
      if (!file)
        throw new AppError(404, "FILE_NOT_FOUND", "GridFS 文件不存在。");
      download(reply, file.filename);
      reply.header("Content-Length", String(file.length));
      return reply.send(fs.openDownloadStream(fid));
    },
  );
  http.delete(
    "/api/connections/:connection_id/gridfs/:file_id",
    { schema: { params: FileParams, querystring: GridQuery, body: Type.Object({
      confirmation: Type.Optional(ConfirmationSchema)
    }, {additionalProperties:false}) } },
    async (request, reply) => {
      const cid = request.params.connection_id,
        { connection, role } = access(app, request, cid, "editor"),
        q = request.query;
      if (connection.read_only)
        throw new AppError(403, "READ_ONLY", "连接已设置为只读。");
      const fid = fileId(request.params.file_id);
      const file = await resource(request, reply, cid, q.database, "gridfs.lookup", async () =>
        (await bucket(cid, q.database, q.bucket)).find({ _id: fid }).next());
      if (!file) throw new AppError(404,"FILE_NOT_FOUND","GridFS 文件不存在。");
      const latest = recheckFileTarget(request, cid, runtimeRevision(connection), role);
      requireConfirmation(fileReview(latest,q.database,q.bucket ?? "fs",file.filename,encode(fid)),request.body.confirmation);
      return app.operations.run({
        actor: actor(request).id, connection, operationId: q.operation_id, signal: waitingSignal(reply), database: q.database,
        command: { "gridfs.delete": q.bucket ?? "fs", id: fid }, collection: q.bucket ?? "fs",
      }, async ticket => {
        const fs = await bucket(cid, q.database, q.bucket, true);
        recheckFileTarget(request, cid, runtimeRevision(connection), role);
        ticket.start();
        await fs.delete(fid);
        store.audit(actor(request).id, cid, "gridfs.delete", q.database);
        return { ok: true };
      });
    },
  );
}
