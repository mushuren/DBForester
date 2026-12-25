import { BSON, ObjectId, type Document } from "mongodb";
import type { CommandQueue } from "./command-queue.js";
import { foregroundMS } from "../shared/command-timeouts.js";
import { AppError, classify } from "./errors.js";
import { applicationCategory } from "../shared/diagnostics.js";
import type { Vault } from "./security.js";
import { id, now, runtimeRevision, type ConnectionRow, type Store } from "./store.js";
import type { Connections } from "./connections.js";
import { observe, prepareProbe } from "./operation-probe.js";
import type { Evidence, OperationState, OperationStatus } from "../shared/operations.js";

export interface WriteRequest {
  actor: string;
  connection: ConnectionRow;
  operationId?: string;
  receipt?: boolean;
  signal?: AbortSignal;
  database: string;
  command: Document;
  node?: string;
  transaction?: string;
  context?: string;
  editorInsert?: boolean;
  collection?: string;
}
export interface WriteTicket {
  id: string;
  start(): void;
  bulkPage(outcome: string, result: Document, more: boolean, issue?: AppError): void;
}
interface Row {
  operation_id: string;
  actor_id: string;
  connection_id: string;
  database_name: string;
  fingerprint: string;
  command: string;
  revision: number;
  collection_name: string | null;
  transaction_id: string | null;
  created_at: number;
  updated_at: number;
  state: OperationState;
  code: string | null;
  summary: string | null;
  probe: string | null;
  evidence: Evidence | null;
  review: string | null;
  resolved: number;
  receipt: number;
}
const attention = "resolved=0 AND (state IN ('queued','running','unknown','partial') OR receipt=1)";
const reviewable = (row: Row) => !row.resolved && (row.state === "unknown" || row.state === "partial");

function status(row: Row): OperationStatus {
  return {
    operation_id: row.operation_id, command: row.command, database: row.database_name,
    collection: row.collection_name ?? undefined, transaction: !!row.transaction_id,
    created_at: row.created_at, updated_at: row.updated_at, state: row.state,
    code: row.code ?? (row.state === "running" && (now() - row.created_at) * 1000 >= foregroundMS ? "BACKGROUND" : undefined),
    evidence: row.evidence ?? undefined, review: row.review ?? undefined, resolved: !!row.resolved,
    needs_attention: !!row.receipt || reviewable(row) || row.state === "queued" || row.state === "running",
    ...JSON.parse(row.summary ?? "{}"),
  };
}

function count(value: any) {
  const n = Number(value?.$numberInt ?? value?.$numberLong ?? value?.$numberDouble ?? value);
  return value != null && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
function summarize(result: Document = {}, previous: number[] = [], issue?:AppError) {
  const counts: Record<string, number> = {};
  const source = result.operationCounts ?? result.total_counts ?? result.counts ?? result;
  for (const k of ["n", "nModified", "nInserted", "nMatched", "nDeleted", "nUpserted",
    "total", "succeeded", "failed", "unattempted", "reported", "unknown", "unreported"]) {
    const n = count(source[k]);
    if (n !== undefined && !(k === "succeeded" && result.errors_only)) counts[k] = n;
  }
  const errors = result.writeErrors ?? result.documents;
  if (Array.isArray(errors)) for (const item of errors) {
    if (previous.length >= 100) break;
    if (result.writeErrors || count(item?.ok) === 0) {
      const index = count(item?.index ?? item?.idx);
      if (index !== undefined) previous.push(index);
    }
  }
  // Store only the catalog identifier and numeric database code in existing JSON summaries.
  const category=issue?.diagnostic?.category ?? applicationCategory(issue?.code);
  const mongo_code=issue?.diagnostic?.mongo_code;
  return JSON.stringify({ counts, failed_indices: previous, category, mongo_code, recorded_at:now() });
}

export class Operations {
  constructor(private store: Store, private vault: Vault, private connections: Connections, private commands: CommandQueue) {}

  recover() {
    // Dispatch starts only after the running transition commits. Never replay either state.
    this.store.run("UPDATE operations SET state='failed',code='NOT_DISPATCHED',receipt=0,probe=NULL,updated_at=? WHERE state='queued'", now());
    this.store.run("UPDATE operations SET state='failed',code='READ_INTERRUPTED',updated_at=? WHERE state='running' AND code='SLOW_QUERY'", now());
    this.store.run("UPDATE operations SET state='unknown',code='INTERRUPTED',receipt=0,updated_at=? WHERE state='running'", now());
  }

  // Ordinary read results stay on their original HTTP response. Only slow reads
  // get a history entry; never store the query, result documents or cursor ID.
  async query<T>(actor: string, connection: ConnectionRow, database: string, name: string,
    run: () => Promise<T>, bytes: number, signal: AbortSignal) {
    const operationId = id(), created = now();
    let running = false, recorded = false;
    const timer = setTimeout(() => {
      try {
        this.store.run(`INSERT INTO operations(operation_id,actor_id,connection_id,revision,fingerprint,
          database_name,command,state,created_at,updated_at,code) VALUES (?,?,?,?,?,?,?,?,?,?,'SLOW_QUERY')`,
          operationId, actor, connection.id, runtimeRevision(connection), operationId,
          database, name, running ? "running" : "queued", created, now());
        recorded = true;
      } catch { /* Do not interrupt an accepted read if its history is unavailable. */ }
    }, foregroundMS);
    let state="failed", issue:AppError|undefined;
    try {
      const result = await this.commands.run(connection.id, () => {
        running = true;
        if (recorded) this.store.run("UPDATE operations SET state='running' WHERE operation_id=?", operationId);
        return run();
      }, bytes, signal);
      state = "succeeded";
      return result;
    } catch (error) {
      if (!recorded) throw error;
      issue=classify(error);
      issue.operationId??=operationId;
      throw issue;
    } finally {
      clearTimeout(timer);
      if (recorded) this.store.run("UPDATE operations SET state=?,updated_at=?,code=?,summary=? WHERE operation_id=?",
        state, now(), issue?.code ?? "SLOW_QUERY", issue ? summarize({},[],issue) : null, operationId);
    }
  }

  background(operationId: string) {
    this.store.run("UPDATE operations SET receipt=1,code='BACKGROUND' WHERE operation_id=? AND state IN ('queued','running')", operationId);
    return { operation_id: operationId, outcome: "pending", background: true };
  }

  private reserve(spec: WriteRequest) {
    const { actor, connection, command, database, node } = spec;
    const name = Object.keys(command)[0], operationId = spec.operationId ?? id(), stamp = now();
    // The original command identifies intent across tabs, logins and fresh document-target revisions.
    const fingerprint = this.vault.operationDigest(BSON.serialize({ actor, cid: connection.id, database,
      node: node || "", command,
      context: ["commitTransaction", "abortTransaction"].includes(name) ? spec.context : undefined }));
    return this.store.transaction(() => {
      const existing = this.store.get<Row>("SELECT * FROM operations WHERE operation_id=?", operationId);
      if (existing && (existing.actor_id !== actor || existing.connection_id !== connection.id || existing.fingerprint !== fingerprint))
        throw new AppError(409, "OPERATION_ID_USED", "操作编号已使用。");
      const duplicate = existing ?? this.store.get<Row>(
        "SELECT * FROM operations WHERE actor_id=? AND connection_id=? AND fingerprint=? AND " + attention,
        actor, connection.id, fingerprint);
      if (duplicate) {
        const error = new AppError(409, "OPERATION_EXISTS",
          "相同操作已登记，本次未重复执行。请在操作记录中核对原结果。", "unknown", { state: duplicate.state });
        error.operationId = duplicate.operation_id;
        throw error;
      }
      if (spec.editorInsert && name === "insert" && Array.isArray(command.documents)) {
        for (const doc of command.documents)
          if (doc && typeof doc === "object" && !Array.isArray(doc) && !Object.hasOwn(doc, "_id")) doc._id = new ObjectId();
      }
      const probe = !spec.transaction && prepareProbe(this.vault, database, command, node);
      const label = spec.collection ?? (probe ? probe.collection : null);
      // No command body, credential or draft is retained.
      this.store.run(`INSERT INTO operations(operation_id,actor_id,connection_id,revision,fingerprint,
        database_name,command,collection_name,transaction_id,state,created_at,updated_at,probe,receipt)
        VALUES (?,?,?,?,?,?,?,?,?,'queued',?,?,?,?)`,
        operationId, actor, connection.id, runtimeRevision(connection), fingerprint, database, name,
        label, spec.transaction ?? null, stamp, stamp, probe ? this.vault.encrypt(probe) : null, (spec.receipt ?? !!spec.operationId) ? 1 : 0);
      return operationId;
    });
  }

  async run(spec: WriteRequest, task: (ticket: WriteTicket) => Promise<Document>): Promise<Document> {
    let operationId: string;
    try { operationId = this.reserve(spec); }
    catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(503, "OPERATION_UNAVAILABLE", "无法安全登记操作，未发送写入。");
    }
    let started = false, cursor = false;
    const failed: number[] = [];
    const finish = (state: OperationState, result?: Document, code?: string, issue?:AppError) => {
      const uncertain = state === "unknown" || state === "partial";
      try {
        this.store.run(`UPDATE operations SET state=?, updated_at=?, code=?, summary=?,
        probe=CASE WHEN ? THEN probe END, receipt=CASE WHEN ? THEN receipt ELSE 0 END
        WHERE operation_id=? AND state IN ('queued','running')`, state, now(), code ?? null,
        summarize(result, failed, issue), uncertain || state === "running" ? 1 : 0,
        state === "succeeded" || state === "running" ? 1 : 0, operationId);
      } catch {
        // The reservation still blocks duplicates. Recovery will only downgrade running to unknown.
        const error = new AppError(503, "RECEIPT_UNAVAILABLE", "操作记录暂时无法更新，请先核对实际结果。", started ? "unknown" : "failed");
        error.operationId = operationId;
        throw error;
      }
    };
    const ticket: WriteTicket = {
      id: operationId,
      start: () => {
        // A context, namespace or group lock can extend the wait after admission.
        this.commands.beforeDispatch(spec.signal);
        if (!this.store.run("UPDATE operations SET state='running',updated_at=? WHERE operation_id=? AND state='queued'",
          now(), operationId).changes) throw new AppError(409, "OPERATION_CHANGED", "操作状态已变化，未执行写入。");
        started = true;
      },
      bulkPage: (outcome, result, more, issue) => {
        cursor = true;
        finish(more ? "running" : outcome === "succeeded" || outcome === "partial" ? outcome : "unknown",
          result, more ? "BULK_CURSOR" : issue?.code, issue);
      },
    };
    try {
      const result = await this.commands.run(spec.connection.id, () => task(ticket),
        BSON.calculateObjectSize(spec.command), spec.signal);
      if (!cursor) {
        const outcome = result.outcome ?? "succeeded";
        finish(["succeeded", "failed", "partial"].includes(outcome) ? outcome : "unknown", result.result);
      }
      return { ...result, operation_id: operationId };
    } catch (error) {
      const issue = classify(error, started);
      if (!started) issue.outcome = "failed";
      if (!cursor && issue.code !== "RECEIPT_UNAVAILABLE") finish(issue.outcome, issue.details as Document, issue.code, issue);
      issue.operationId = operationId;
      throw issue;
    }
  }

  private owned(actor: string, cid: string, operationId: string) {
    const row = this.store.get<Row>("SELECT * FROM operations WHERE actor_id=? AND connection_id=? AND operation_id=?", actor, cid, operationId);
    if (!row) throw new AppError(404, "OPERATION_NOT_FOUND", "找不到该操作记录。");
    return row;
  }
  get(actor: string, cid: string, operationId: string) {
    return status(this.owned(actor, cid, operationId));
  }
  list(actor: string, cid: string, offset: number) {
    const rows = this.store.all<Row>(`SELECT * FROM operations WHERE actor_id=? AND connection_id=?
      ORDER BY (${attention}) DESC, created_at DESC, rowid DESC LIMIT 51 OFFSET ?`, actor, cid, offset);
    const pending = this.store.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM operations WHERE actor_id=? AND connection_id=? AND " + attention, actor, cid)!;
    return { operations: rows.slice(0, 50).map(status), has_more: rows.length > 50, pending: pending.count };
  }
  received(actor: string, cid: string, operationId: string) {
    const row = this.owned(actor, cid, operationId);
    if (row.state !== "succeeded") throw new AppError(409, "OPERATION_UNCONFIRMED", "此操作尚未确认成功。");
    this.store.run("UPDATE operations SET receipt=0 WHERE operation_id=?", operationId);
    return this.get(actor, cid, operationId);
  }
  async verify(actor: string, connection: ConnectionRow, operationId: string, recheck: () => void) {
    const row = this.owned(actor, connection.id, operationId);
    if (!reviewable(row)) throw new AppError(409, "NOT_REVIEWABLE", "该操作当前无需核对。");
    let evidence: Evidence = "manual";
    if (runtimeRevision(connection) !== row.revision) evidence = "target_changed";
    else if (row.probe) {
      try {
        const probe = this.vault.decrypt<NonNullable<ReturnType<typeof prepareProbe>>>(row.probe);
        const client = await this.connections.get(connection.id, probe.node);
        recheck();
        evidence = await observe(this.vault, client, probe);
      } catch { evidence = "unavailable"; }
    }
    recheck();
    if (!this.store.run("UPDATE operations SET evidence=?,review=?,updated_at=? WHERE operation_id=? AND resolved=0 AND review IS ?",
      evidence, id(), now(), operationId, row.review).changes)
      throw new AppError(409, "REVIEW_CHANGED", "核对记录已变化，请刷新。");
    return this.get(actor, connection.id, operationId);
  }
  resolve(actor: string, cid: string, operationId: string, review?: string) {
    const row = this.owned(actor, cid, operationId);
    if (!reviewable(row) || !review || review !== row.review)
      throw new AppError(409, "REVIEW_REQUIRED", "请先核对最新记录，再确认重复操作风险。");
    this.store.transaction(() => {
      this.store.run("UPDATE operations SET resolved=1,probe=NULL,review=NULL,updated_at=? WHERE operation_id=?", now(), operationId);
      this.store.audit(actor, cid, "operation.review", row.database_name, row.state, { reason: operationId });
    });
    return this.get(actor, cid, operationId);
  }
}
