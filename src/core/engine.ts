import {
  BSON,
  type MongoClient,
  type ClientSession,
  type Document,
  type ChangeStream,
  type RunCommandCursor,
} from "mongodb";
import { randomUUID } from "node:crypto";
import { AppError, classify, communicationTimeout, mongoCode } from "./errors.js";
import { diagnostic, mongoCategory } from "../shared/diagnostics.js";
import { BulkProgress, classicCounts } from "./write-counts.js";
import type { CommandQueue } from "./command-queue.js";
import { communicationLimit } from "./connections.js";
import { commandClass } from "../shared/command-timeouts.js";
import { commandName, encode } from "./serialization.js";
import { commandEntry } from "./catalog.js";
import { isRead, writesPipeline } from "./policy.js";
import { KeyedLock } from "./locks.js";
import type { AuditFields, Store } from "./store.js";
import type { WriteTicket } from "./operations.js";
import type { ContextStatus } from "../shared/api-model.js";
export type ContextKind =
  | "session"
  | "transaction"
  | "cursor"
  | "change_stream";
interface Context {
  id: string;
  actor: string;
  /** Cleanup ownership only. Access is still checked by actor and connection. */
  login?: string;
  connection: string;
  database: string;
  kind: ContextKind;
  originDatabase: string;
  collection?: string;
  client: MongoClient;
  session: ClientSession;
  transactionState?: ContextStatus["transaction_state"];
  transactionId?: string;
  decisionRecorded?: boolean;
  touched: number;
  cursor?: RunCommandCursor | ChangeStream;
  pending: Document[];
  stream: boolean;
  tailable: boolean;
  mutating: boolean;
  command: string;
  bulk?: BulkProgress;
  bulkTicket?: WriteTicket;
  draining?: Promise<void>;
  cursorTimeout?: number;
}
const cursorCommands = new Set([
  "find",
  "aggregate",
  "listCollections",
  "listIndexes",
  "bulkWrite",
  "checkMetadataConsistency",
]);
const contextActions: Record<string, string> = {
  getMore: "next",
  killCursors: "close_cursor",
  commitTransaction: "commit",
  abortTransaction: "abort",
  endSessions: "close",
  refreshSessions: "refresh",
};
const driverFields = new Set([
  "lsid",
  "txnnumber",
  "autocommit",
  "starttransaction",
  "$clustertime",
  "$db",
  "$readpreference",
]);
const placeholders = (v: unknown): boolean =>
  typeof v === "string"
    ? /^__REQUIRED_.*__$/.test(v)
    : Array.isArray(v)
      ? v.some(placeholders)
      : !!v && typeof v === "object"
        ? Object.entries(v).some(([k, x]) => placeholders(k) || placeholders(x))
        : false;
export function assertWriteResult(result: Document, command?: Document): void {
  const errors = result.writeErrors,
    concern = result.writeConcernError ?? result.writeConcernErrors?.[0];
  if ((Array.isArray(errors) && errors.length) || concern) {
    const details: Document = { redacted: true, counts: {} };
    for (const key of [
      "n",
      "nModified",
      "nInserted",
      "nMatched",
      "nRemoved",
      "nDeleted",
      "nUpserted",
    ])
      if (result[key] !== undefined) details.counts[key] = Number(result[key]);
    if (Array.isArray(errors) && errors.length) {
      details.writeErrors = errors
        .slice(0, 100)
        .map((e: Document) => ({
          index: Number(e.index),
          code: mongoCode(e.code),
          errmsg: diagnostic(mongoCategory(mongoCode(e.code))).reason,
        }));
      details.writeErrorsTotal = errors.length;
      details.writeErrorsTruncated = details.writeErrors.length < errors.length;
      const counts=!concern && command ? classicCounts(command,result,errors) : undefined;
      if (counts) details.operationCounts=counts;
    }
    if (concern)
      details.writeConcernError = {
        code: mongoCode(concern.code) ?? 64,
        errmsg: "MongoDB 未确认写入结果。",
      };
    const rejected = details.operationCounts?.succeeded === 0 ||
      (command && ((commandName(command) === "update" && !command.updates?.[0]?.multi) ||
        (commandName(command) === "delete" && Number(command.deletes?.[0]?.limit) === 1)) &&
        (command.updates ?? command.deletes)?.length === 1 && errors?.length === 1 && Number(result.n) === 0);
    const code=concern ? mongoCode(concern.code) ?? 64
      : errors?.length===1 ? mongoCode(errors[0].code) : undefined;
    const outcome = concern ? "unknown" : rejected ? "failed" : "partial";
    const info = diagnostic(concern ? "writeConcern" : rejected && code !== undefined ? mongoCategory(code) : "batch",outcome,code);
    throw new AppError(
      concern ? 409 : 422,
      "WRITE_INCOMPLETE",
      info.reason + info.hint, outcome, details, info,
    );
  }
}
export class Engine {
  constructor(private readonly auditStore?: Pick<Store, "audit">, private readonly commands?: CommandQueue) {}
  private contexts = new Map<string, Context>();
  private locks = new KeyedLock();
  private closed = false;
  readonly maxPageBytes = 4 * 1024 * 1024;
  private allocate(
    client: MongoClient,
    actor: string,
    connection: string,
    database: string,
    kind: ContextKind,
    login?: string,
  ): Context {
    if (this.closed) throw new AppError(503, "SHUTTING_DOWN", "服务正在关闭。");
    if (this.contexts.size >= 128)
      throw new AppError(
        429,
        "CONTEXT_LIMIT",
        "活动会话或游标过多，请先关闭不再使用的上下文。",
      );
    const ctx: Context = {
      id: randomUUID(),
      actor,
      login,
      connection,
      database,
      originDatabase: database,
      kind,
      client,
      session: client.startSession(),
      transactionState: kind === "transaction" ? "active" : undefined,
      touched: Date.now(),
      pending: [],
      stream: false,
      tailable: false,
      mutating: false,
      command: "",
    };
    this.contexts.set(ctx.id, ctx);
    return ctx;
  }
  private transactionState(ctx: Context): ContextStatus["transaction_state"] {
    // A failed commit can end the driver's transaction while leaving its session usable.
    if (ctx.transactionState === "active" && !ctx.session.inTransaction()) return "ended";
    return ctx.transactionState;
  }
  private assertActive(ctx: Context) {
    const state = this.transactionState(ctx);
    if (state && state !== "active")
      throw new AppError(409, "TRANSACTION_INACTIVE",
        state === "unknown" ? "事务结果待核对，不能继续执行命令。" : "事务已结束，请重新创建事务。");
  }
  private idleSince(ctx: Context, now: number) {
    return ctx.draining || this.locks.busy(ctx.id) ? now : ctx.touched;
  }
  /** Observing status must never renew the five-minute idle lifetime. */
  status(actor: string, cid: string): ContextStatus[] {
    const now = Date.now();
    return [...this.contexts.values()]
      .filter(c => c.actor === actor && c.connection === cid && this.idleSince(c, now) >= now - 300000)
      .map(c => ({
        id: c.id, kind: c.kind, origin_database: c.originDatabase, database: c.database,
        collection: c.collection, cursor_open: !!c.cursor,
        transaction_active: this.transactionState(c) === "active",
        transaction_state: this.transactionState(c),
        expires_at: this.idleSince(c, now) + 300000,
      }));
  }
  activity() {
    const now = Date.now();
    const live = [...this.contexts.values()].filter(c => this.idleSince(c, now) >= now - 300000);
    return { contexts: live.length, transactions: live.filter(c => this.transactionState(c) === "active").length,
      subscriptions: live.filter(c => c.kind === "change_stream").length };
  }
  private owned(actor: string, cid: string, contextId: string): Context {
    const context = this.contexts.get(contextId);
    if (!context || context.actor !== actor || context.connection !== cid)
      throw new AppError(
        404,
        "CONTEXT_NOT_FOUND",
        "上下文不存在、已过期或不属于当前账号。",
      );
    if (!context.draining && context.touched < Date.now() - 300000)
      throw new AppError(410, "CONTEXT_EXPIRED", "上下文已过期，请重新创建。");
    context.touched = Date.now();
    return context;
  }
  private async disposeCursor(ctx: Context) {
    const cursor = ctx.cursor;
    ctx.bulkTicket?.bulkPage("unknown", ctx.bulk?.interrupt() ?? {}, false);
    ctx.bulkTicket = undefined;
    ctx.bulk = undefined;
    ctx.cursor = undefined;
    ctx.pending = [];
    if (cursor) await cursor.close().catch(() => {});
  }
  // Continuations of bulkWrite already belong to the original write receipt.
  cursorInfo(actor: string, cid: string, contextId?: string) {
    const ctx = contextId && this.contexts.get(contextId);
    if (ctx && ctx.actor === actor && ctx.connection === cid)
      return { database: ctx.database, hasWriteReceipt: !!ctx.bulkTicket };
  }
  // This opaque audit key grants no access to the driver's session or the workbench context.
  transactionId(actor: string, cid: string, contextId?: string) {
    const ctx = contextId && this.contexts.get(contextId);
    return ctx && ctx.actor === actor && ctx.connection === cid ? ctx.transactionId : undefined;
  }
  private finishTransaction(ctx: Context, status: NonNullable<AuditFields["transaction_status"]>, reason: string) {
    if (!ctx.transactionId || ctx.decisionRecorded) return;
    const outcome = status === "failed" || status === "unknown" ? status : "succeeded";
    this.auditStore?.audit(ctx.actor, ctx.connection, "transaction.end", ctx.originDatabase, outcome, {
      transaction_id: ctx.transactionId, transaction_status: status, reason,
    });
    ctx.decisionRecorded = true;
  }
  private uncertainCommand(ctx: Context) {
    if (ctx.kind !== "transaction" || ctx.decisionRecorded) return;
    ctx.transactionState = "unknown";
    this.finishTransaction(ctx, "unknown", "command");
  }
  private async dispose(ctx: Context, reason = "close") {
    if (ctx.draining) await ctx.draining;
    if (!this.contexts.delete(ctx.id)) return;
    try {
      await this.disposeCursor(ctx);
      let rolledBack = false;
      if (ctx.session.inTransaction()) {
        try {
          await ctx.session.abortTransaction();
          rolledBack = true;
        } catch {
          // Cleanup must still end the session. Never infer a rollback from a failed abort.
        }
      }
      this.finishTransaction(ctx, rolledBack && ctx.transactionState !== "unknown" ? "rolled_back" : "unknown", reason);
    } finally {
      await ctx.session.endSession();
    }
  }
  private bounded(value: Document, mutating = false): Document {
    if (BSON.calculateObjectSize(value) > this.maxPageBytes)
      throw new AppError(
        413,
        "RESULT_TOO_LARGE",
        "结果超过展示限制，请使用投影、分页或导出。",
        mutating ? "unknown" : "failed",
      );
    return value;
  }
  private async openCursor(ctx: Context, command: Document) {
    const name = commandName(command);
    ctx.bulk = name==="bulkWrite" ? new BulkProgress(command) : undefined;
    ctx.command = name;
    ctx.cursorTimeout = communicationLimit(ctx.client, commandClass(name, !ctx.mutating, command.pipeline));
    ctx.stream = false;
    ctx.tailable = !!command.tailable;
    const pipeline = command.pipeline;
    if (
      name === "aggregate" &&
      Array.isArray(pipeline) &&
      pipeline[0]?.$changeStream
    ) {
      if (ctx.kind === "transaction")
        throw new AppError(422, "INVALID_CONTEXT", "事务中不能创建变更订阅。");
      const options = {
        ...pipeline[0].$changeStream,
        maxAwaitTimeMS: 1000,
        batchSize: 100,
        session: ctx.session,
      };
      const target =
        typeof command.aggregate === "string"
          ? ctx.client.db(ctx.database).collection(command.aggregate)
          : ctx.database === "admin" && options.allChangesForCluster
            ? ctx.client
            : ctx.client.db(ctx.database);
      delete options.allChangesForCluster;
      ctx.cursor = target.watch(pipeline.slice(1), options);
      ctx.stream = true;
    } else {
      const bounded = { ...command };
      if (name === "find")
        bounded.batchSize = Math.min(Number(command.batchSize ?? 100), 100);
      else bounded.cursor = { ...(command.cursor ?? {}), batchSize: 100 };
      ctx.cursor = ctx.client
        .db(ctx.database)
        .runCursorCommand(bounded, {
          session: ctx.session,
          // Low-level command cursors do not inherit the client's BSON decoding options.
          promoteValues: false,
          promoteLongs: false,
          bsonRegExp: true,
        });
      if (command.tailable && command.awaitData) ctx.cursor.setMaxTimeMS(1000);
    }
  }
  // Cursors and transaction decisions have no per-call abort option. A session
  // must retain its MongoClient. Ignore late replies but keep its slot and lock
  // on further use until the driver finishes with the same session.
  private async sessionWait<T>(ctx: Context, work: Promise<T>, limit: number, mutating: boolean): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const finish = () => ctx.cursor ? this.disposeCursor(ctx) : undefined;
          ctx.draining = work.then(finish, finish).finally(() => {
            ctx.draining = undefined;
            ctx.touched = Date.now();
          });
          this.commands?.hold(ctx.connection, ctx.draining);
          reject(communicationTimeout(mutating));
        }, limit);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  private async page(ctx: Context): Promise<Document> {
    if (!ctx.cursor)
      throw new AppError(409, "CURSOR_NOT_OPEN", "当前上下文没有活动游标。");
    const documents: Document[] = [];
    let size = 128,
      ended = false;
    const session = ctx.kind === "session" || ctx.kind === "transaction";
    const deadline = Date.now() + 2000;
    try {
      while (documents.length < 100) {
        let item = ctx.pending.shift();
        if (item === undefined) {
          if (ctx.stream || ctx.tailable) {
            if (Date.now() > deadline) break;
            const read = ctx.cursor.tryNext();
            item = (await (session ? this.sessionWait(ctx, read, ctx.cursorTimeout!, ctx.mutating) : read)) ?? undefined;
            if (item === undefined) {
              ended = ctx.cursor.closed;
              break;
            }
          } else {
            const read = ctx.cursor.next();
            item = (await (session ? this.sessionWait(ctx, read, ctx.cursorTimeout!, ctx.mutating) : read)) ?? undefined;
            if (item === undefined) {
              ended = true;
              break;
            }
          }
        }
        const bytes = BSON.calculateObjectSize({ value: item });
        if (size + bytes > this.maxPageBytes) {
          ctx.pending.unshift(item);
          if (!documents.length)
            throw new AppError(
              413,
              "DOCUMENT_TOO_LARGE",
              "单个文档超过展示限制，请通过文件导出。",
              ctx.mutating ? "unknown" : "failed",
            );
          break;
        }
        size += bytes;
        documents.push(item);
      }
    } catch (error) {
      ctx.pending.unshift(...documents);
      const issue=classify(error, ctx.mutating);
      if (ctx.bulk && (ctx.bulkTicket || documents.length || issue.outcome==="unknown")) {
        const progress=ctx.bulk.interrupt(documents);
        issue.outcome="unknown";
        issue.details=progress;
        if (ctx.bulkTicket) {
          // A failed continuation cannot undo an already dispatched bulk operation.
          issue.operationId=ctx.bulkTicket.id;
          ctx.bulkTicket.bulkPage("unknown",progress,false,issue);
          ctx.bulkTicket=undefined;
        }
      }
      throw issue;
    } finally {
      ctx.touched = Date.now();
    }
    const hasMore = !ended && (ctx.pending.length > 0 || !ctx.cursor.closed);
    const result: Document = {
      documents,
      has_more: hasMore,
      kind: ctx.stream ? "change_stream" : "cursor",
    };
    if (ctx.stream)
      result.resume_token = (ctx.cursor as ChangeStream).resumeToken;
    let outcome: string | undefined;
    if (ctx.bulk) {
      const page=ctx.bulk.page(documents,hasMore);
      outcome=page.outcome;
      Object.assign(result,page);
    }
    const operationId = ctx.bulkTicket?.id;
    if (ctx.bulkTicket && outcome) {
      ctx.bulkTicket.bulkPage(outcome, result, hasMore);
      if (!hasMore) ctx.bulkTicket = undefined;
    }
    if (outcome === "unknown") this.uncertainCommand(ctx);
    if (!hasMore) {
      await this.disposeCursor(ctx);
      if (ctx.kind === "cursor" || ctx.kind === "change_stream")
        await this.dispose(ctx);
    }
    return {
      result: encode(result),
      ...(this.contexts.has(ctx.id) ? { context_id: ctx.id } : {}),
      ...(outcome ? { outcome } : {}),
      ...(operationId ? { operation_id: operationId } : {}),
    };
  }
  async create(
    client: MongoClient,
    actor: string,
    cid: string,
    database: string,
    kind: ContextKind,
    collection?: string,
    pipeline: Document[] = [],
    login?: string,
  ): Promise<Document> {
    if (!["session", "transaction", "cursor", "change_stream"].includes(kind))
      throw new AppError(422, "INVALID_CONTEXT", "未知上下文类型。");
    if (writesPipeline(pipeline))
      throw new AppError(
        422,
        "WRITE_PIPELINE",
        "请通过明确授权的执行请求提交写入管道。",
      );
    const ctx = this.allocate(client, actor, cid, database, kind, login);
    ctx.collection = collection;
    try {
      if (kind === "transaction") {
        ctx.session.startTransaction({ maxCommitTimeMS: communicationLimit(client, "write") });
        const transaction_id = randomUUID();
        this.auditStore?.audit(actor, cid, "transaction.start", database, "succeeded", { transaction_id });
        ctx.transactionId = transaction_id;
      }
      if (kind === "cursor" && !collection)
        throw new AppError(422, "COLLECTION_REQUIRED", "查询游标需要集合名称。");
      if (kind === "cursor" || kind === "change_stream") {
        const command = kind === "change_stream"
          ? { aggregate: collection ?? 1, pipeline: [{ $changeStream: {} }, ...pipeline] }
          : pipeline.length
            ? { aggregate: collection, pipeline, cursor: {} }
            : { find: collection, filter: {} };
        return await this.locks.run(ctx.id, async () => {
          await this.openCursor(ctx, command);
          return this.page(ctx);
        });
      }
      return { result: { ok: 1, kind }, context_id: ctx.id };
    } catch (error) {
      await this.dispose(ctx);
      throw classify(error);
    }
  }
  async execute(
    client: MongoClient,
    actor: string,
    cid: string,
    database: string,
    command: Document,
    contextId?: string,
    checkAccess: () => void = () => {},
    login?: string,
    ticket?: WriteTicket,
  ): Promise<Document> {
    if (this.closed) throw new AppError(503, "SHUTTING_DOWN", "服务正在关闭。");
    const name = commandName(command),
      entry = commandEntry(name),
      mutating = !isRead(command);
    if (Object.keys(command).some((k) => driverFields.has(k.toLowerCase())))
      throw new AppError(
        422,
        "DRIVER_FIELDS",
        "会话、事务和路由字段由驱动管理。",
      );
    if (!entry || entry.status === "removed")
      throw new AppError(
        422,
        "UNSUPPORTED_COMMAND",
        "此命令不在当前支持的命令目录中。",
      );
    if (["authenticate", "logout"].includes(name))
      throw new AppError(
        422,
        "CONNECTION_AUTH",
        "请通过连接管理修改认证信息。",
      );
    if (contextActions[name]) {
      if (!contextId)
        throw new AppError(
          422,
          "CONTEXT_REQUIRED",
          "此命令需要当前账号拥有的上下文。",
        );
      return this.action(actor, cid, contextId, contextActions[name], checkAccess, ticket);
    }
    if (placeholders(command))
      throw new AppError(422, "PLACEHOLDER", "请填写命令模板中的必填项。");
    if (name === "startSession") {
      checkAccess();
      if (contextId) throw new AppError(409, "CONTEXT_EXISTS", "已选择会话。");
      return this.create(client, actor, cid, database, "session", undefined, [], login);
    }
    const wantsCursor =
      cursorCommands.has(name) && !(name === "aggregate" && command.explain);
    const run = async (ctx?: Context) => {
      if (ctx?.draining) await ctx.draining;
      checkAccess();
      if (ctx) {
        this.assertActive(ctx);
        if (ctx.client !== client)
          throw new AppError(
            409,
            "CONNECTION_CHANGED",
            "连接已经变化，请重新创建上下文。",
          );
        if (!["session", "transaction"].includes(ctx.kind) || ctx.cursor)
          throw new AppError(409, "CONTEXT_BUSY", "请先关闭当前游标。");
        ctx.database = database;
        ctx.mutating = mutating;
      }
      let created: Context | undefined;
      const controller = ctx && !wantsCursor ? new AbortController() : undefined;
      const timer = controller && setTimeout(() => controller.abort(communicationTimeout(mutating)),
        communicationLimit(client, commandClass(name, !mutating, command.pipeline)));
      try {
        if (wantsCursor) {
          const current =
            ctx ??
            (created = this.allocate(client, actor, cid, database, "cursor", login));
          current.mutating = mutating;
          const firstPage = async () => {
            ticket?.start();
            await this.openCursor(current, command);
            const page = await this.page(current);
            if (ticket && name === "bulkWrite") {
              if (page.result?.has_more) current.bulkTicket = ticket;
              ticket.bulkPage(page.outcome, page.result, !!page.result?.has_more);
            }
            return page;
          };
          // An allocated cursor is visible to logout and expiry before its first reply.
          return await (created ? this.locks.run(created.id, firstPage) : firstPage());
        }
        ticket?.start();
        const result = await client
          .db(database)
          .command(command, {
            ...(ctx ? { session: ctx.session } : {}),
            signal: controller?.signal,
          });
        if (mutating && Number(result.ok) !== 1)
          throw new AppError(503, "WRITE_UNCONFIRMED", "未收到有效写入确认，请核对实际结果。", "unknown");
        assertWriteResult(result, command);
        if (ticket && ["insert", "update", "delete"].includes(name) &&
            (result.n == null || !Number.isSafeInteger(Number(result.n)) || Number(result.n) < 0 ||
            (name === "insert" && Number(result.n) !== command.documents?.length))) {
          throw new AppError(503, "WRITE_UNCONFIRMED", "无法确认实际写入数量，请核对结果。", "unknown");
        }
        return {
          result: encode(this.bounded(result, mutating)),
          ...(ctx ? { context_id: ctx.id } : {}),
        };
      } catch (error) {
        if (created) await this.dispose(created);
        // No first page was handed out. A later getMore failure keeps its own pending rows.
        else if (ctx && wantsCursor && !ctx.draining) await this.disposeCursor(ctx);
        const issue = controller?.signal.aborted ? communicationTimeout(mutating) : classify(error, mutating);
        if (ctx && issue.outcome === "unknown") this.uncertainCommand(ctx);
        throw issue;
      } finally {
        clearTimeout(timer);
        if (ctx) ctx.touched = Date.now();
      }
    };
    return contextId
      ? this.locks.run(contextId, () => run(this.owned(actor, cid, contextId)))
      : run();
  }
  async action(
    actor: string,
    cid: string,
    contextId: string,
    action: string,
    checkAccess: () => void = () => {},
    ticket?: WriteTicket,
  ): Promise<Document> {
    return this.locks.run(contextId, async () => {
      const ctx = this.owned(actor, cid, contextId);
      if (ctx.draining) await ctx.draining;
      checkAccess();
      if (action !== "close") this.assertActive(ctx);
      try {
        if (action === "next") {
          // A session may be reused for both read cursors and bulk writes.
          const cursor_read_only = !ctx.mutating;
          return { ...await this.page(ctx), cursor_read_only };
        }
        if (action === "close") {
          await this.dispose(ctx);
          return { result: { ok: 1, closed: true } };
        }
        if (action === "close_cursor") {
          await this.disposeCursor(ctx);
          if (["cursor", "change_stream"].includes(ctx.kind)) {
            await this.dispose(ctx);
            return { result: { ok: 1, closed: true } };
          }
          return { result: { ok: 1, cursor_closed: true }, context_id: ctx.id };
        }
        if (action === "refresh") {
          await ctx.client
            .db("admin")
            .command(
              { refreshSessions: [ctx.session.id] },
              { session: ctx.session },
            );
          return { result: { ok: 1 }, context_id: ctx.id };
        }
        if (!["commit", "abort"].includes(action) || ctx.kind !== "transaction")
          throw new AppError(
            422,
            "INVALID_CONTEXT_ACTION",
            "此上下文不支持该操作。",
          );
        if (ctx.cursor)
          throw new AppError(409, "CURSOR_OPEN", "请先关闭当前游标。");
        ticket?.start();
        ctx.transactionState = "ending";
        try {
          const work = action === "commit" ? ctx.session.commitTransaction() : ctx.session.abortTransaction();
          await this.sessionWait(ctx, work, communicationLimit(ctx.client, "write"), true);
        } catch (error) {
          const issue = classify(error, true);
          ctx.transactionState = issue.outcome === "unknown" ? "unknown" : "ended";
          this.finishTransaction(ctx, issue.outcome === "unknown" ? "unknown" : "failed", "explicit_" + action);
          if (ctx.transactionState === "ended") await this.dispose(ctx).catch(() => {});
          throw issue;
        }
        ctx.transactionState = "ended";
        this.finishTransaction(ctx, action === "commit" ? "committed" : "rolled_back", "explicit_" + action);
        await this.dispose(ctx);
        return { result: { ok: 1, transaction: action } };
      } catch (error) {
        const issue = classify(error, action === "commit" || ctx.mutating);
        if (action === "next" && issue.outcome === "unknown") this.uncertainCommand(ctx);
        throw issue;
      }
    });
  }
  async invalidateLogin(actor: string, login: string) {
    await Promise.all(
      [...this.contexts.values()]
        .filter(c => c.actor === actor && c.login === login)
        .map(c => this.locks.run(c.id, () => this.dispose(c, "logout"))),
    );
  }
  async invalidateActor(actor: string, cid?: string) {
    await Promise.all(
      [...this.contexts.values()]
        .filter((c) => c.actor === actor && (!cid || c.connection === cid))
        .map((c) => this.locks.run(c.id, () => this.dispose(c, cid ? "grant_changed" : "member_changed"))),
    );
  }
  async invalidate(cid: string, reason = "connection_changed") {
    await Promise.all(
      [...this.contexts.values()]
        .filter((c) => c.connection === cid)
        .map((c) => this.locks.run(c.id, () => this.dispose(c, reason))),
    );
  }
  async reap() {
    await Promise.all(
      [...this.contexts.values()]
        .filter(c => !c.draining && !this.locks.busy(c.id) && c.touched < Date.now() - 300000)
        .map((c) =>
          this.locks.run(c.id, async () => {
            if (c.touched < Date.now() - 300000) await this.dispose(c, "timeout");
          }),
        ),
    );
  }
  async close() {
    this.closed = true;
    await this.locks.drain();
    await Promise.allSettled(
      [...this.contexts.values()].map((c) => this.dispose(c, "shutdown")),
    );
  }
}
