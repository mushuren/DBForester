import { databaseFilename } from "../shared/brand.js";
import { migrateFileSources } from "./file-sources.js";
import Database from "better-sqlite3";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ConnectionEnvironment, Member, Role, TaskState } from "../shared/contracts.js";
import type { EffectiveGrant } from "../shared/api-model.js";
import { AppError } from "./errors.js";
export const now = () => Date.now() / 1000;
export const id = () => randomUUID();
export interface ConnectionRow {
  id: string;
  name: string;
  secret: string;
  read_only: number;
  created_at: number;
  updated_at: number;
  runtime_revision?: number | null;
  environment_name?: string | null;
  environment_color?: ConnectionEnvironment["color"] | null;
  position: number;
}
export function runtimeRevision(row: Pick<ConnectionRow,"runtime_revision"|"updated_at">) {
  return row.runtime_revision ?? row.updated_at;
}
export interface Task {
  id: string;
  connection_id: string;
  actor_id: string;
  kind: "tool" | "group";
  state: TaskState;
  created_at: number;
  updated_at: number;
  [key: string]: any;
}
export interface AuditFields {
  transaction_id?: string;
  collection_name?: string;
  affected_count?: number;
  transaction_status?: "committed" | "rolled_back" | "failed" | "unknown";
  reason?: string;
  file_event?: string;
}
function connectionRole(platformAdmin: boolean, direct: Role | null): Role | null {
  return platformAdmin ? "admin" : direct;
}
export class Store {
  readonly db: Database.Database;
  constructor(directory: string, instanceId: string) {
    this.db = new Database(path.join(directory, databaseFilename));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(`
   CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS members(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,is_admin INTEGER NOT NULL,disabled INTEGER NOT NULL DEFAULT 0,created_at REAL NOT NULL);
   CREATE TABLE IF NOT EXISTS operations(
     operation_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, connection_id TEXT NOT NULL,
     revision REAL NOT NULL, fingerprint TEXT NOT NULL, database_name TEXT NOT NULL,
     command TEXT NOT NULL, collection_name TEXT, transaction_id TEXT,
     state TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL,
     probe TEXT, code TEXT, summary TEXT, evidence TEXT, review TEXT,
     receipt INTEGER NOT NULL DEFAULT 0, resolved INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX IF NOT EXISTS operation_active ON operations(connection_id) WHERE state IN ('queued','running');
   CREATE INDEX IF NOT EXISTS operation_history ON operations(actor_id,connection_id,created_at DESC);
   CREATE UNIQUE INDEX IF NOT EXISTS operation_guard ON operations(actor_id,connection_id,fingerprint)
     WHERE resolved=0 AND (state IN ('queued','running','unknown','partial') OR receipt=1);
   CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,csrf TEXT NOT NULL,expires_at REAL NOT NULL);
   CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,name TEXT NOT NULL,secret TEXT NOT NULL,read_only INTEGER NOT NULL,created_at REAL NOT NULL,updated_at REAL NOT NULL,position INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS grants(connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('reader','editor','admin')),PRIMARY KEY(connection_id,user_id));
   CREATE TABLE IF NOT EXISTS workbench_editors(
     user_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
     editor TEXT NOT NULL CHECK(editor IN ('visual','json')));
   CREATE TABLE IF NOT EXISTS workbench_layouts(
     user_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     mode TEXT NOT NULL, screen TEXT NOT NULL, height INTEGER, collapsed INTEGER NOT NULL,
     PRIMARY KEY(user_id,mode,screen));
   CREATE TABLE IF NOT EXISTS workbench_previews(
     user_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
     source_key TEXT NOT NULL, PRIMARY KEY(user_id,connection_id,source_key));
   CREATE TABLE IF NOT EXISTS query_history(
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
     digest TEXT NOT NULL, payload TEXT NOT NULL, updated_at REAL NOT NULL, UNIQUE(user_id,connection_id,digest));
   CREATE INDEX IF NOT EXISTS query_history_age ON query_history(updated_at);
   CREATE TABLE IF NOT EXISTS query_favorites(
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
     connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE, payload TEXT NOT NULL, updated_at REAL NOT NULL);
   CREATE INDEX IF NOT EXISTS personal_favorites ON query_favorites(user_id,connection_id,updated_at);
   CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_id TEXT,connection_id TEXT,action TEXT NOT NULL,database_name TEXT,outcome TEXT NOT NULL,created_at REAL NOT NULL);
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,actor_id TEXT NOT NULL,kind TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL,created_at REAL NOT NULL,updated_at REAL NOT NULL);
   CREATE INDEX IF NOT EXISTS tasks_connection ON tasks(connection_id,kind,created_at);
   CREATE INDEX IF NOT EXISTS tasks_pending_review ON tasks(state)
     WHERE state IN ('needs_verification','needs_recovery','unknown');
   CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,actor_id TEXT NOT NULL,name TEXT NOT NULL,relative_path TEXT NOT NULL,size INTEGER NOT NULL,kind TEXT NOT NULL,created_at REAL NOT NULL);
   CREATE TABLE IF NOT EXISTS role_descriptions(
     connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,source_id TEXT NOT NULL,
     db TEXT NOT NULL,role TEXT NOT NULL,display_name TEXT NOT NULL,description TEXT NOT NULL,revision INTEGER NOT NULL,
     PRIMARY KEY(connection_id,source_id,db,role)
   );
   CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,actor_id TEXT NOT NULL,payload TEXT NOT NULL,expires_at REAL NOT NULL,job_id TEXT);
  `);
    const owner = this.state<string>("instance_id");
    if (owner && owner !== instanceId) {
      this.db.close();
      throw new AppError(409, "INSTANCE_MISMATCH", "数据库与实例密钥不匹配。");
    }
    const connectionColumns = this.db.pragma("table_info(connections)") as {name:string}[];
    if (!connectionColumns.some(column=>column.name==="runtime_revision"))
      this.db.exec("ALTER TABLE connections ADD COLUMN runtime_revision REAL");
    this.transaction(() => {
      for (const column of ["environment_name", "environment_color"]) {
        if (!connectionColumns.some(item => item.name === column))
          this.db.exec("ALTER TABLE connections ADD COLUMN " + column + " TEXT");
      }
      // Pre-migration records have no trustworthy origin. Leave them NULL.
      for (const table of ["query_history", "query_favorites"]) {
        const fields = this.db.pragma("table_info(" + table + ")") as {name:string}[];
        if (!fields.some(field => field.name === "source_key"))
          this.db.exec("ALTER TABLE " + table + " ADD COLUMN source_key TEXT");
        this.db.exec(`CREATE INDEX IF NOT EXISTS ${table}_source ON ${table}(user_id,connection_id,source_key,updated_at)`);
      }
      migrateFileSources(this);
      const columns = this.db.pragma("table_info(audit)") as { name: string }[];
      for (const [field, type] of Object.entries({
        transaction_id: "TEXT", collection_name: "TEXT", affected_count: "INTEGER",
        transaction_status: "TEXT", reason: "TEXT", file_event: "TEXT", connection_label: "TEXT",
      })) {
        if (!columns.some(column => column.name === field))
          this.db.exec(`ALTER TABLE audit ADD COLUMN ${field} ${type}`);
      }
      this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS audit_transaction_end
        ON audit(transaction_id) WHERE action='transaction.end';
        CREATE INDEX IF NOT EXISTS audit_transaction_start
        ON audit(transaction_id) WHERE action='transaction.start';
        CREATE INDEX IF NOT EXISTS audit_time ON audit(created_at,id);
        CREATE INDEX IF NOT EXISTS audit_actor ON audit(actor_id,id);
        CREATE INDEX IF NOT EXISTS audit_connection ON audit(connection_id,id);
        CREATE INDEX IF NOT EXISTS audit_transaction ON audit(transaction_id,id);
        CREATE INDEX IF NOT EXISTS audit_action ON audit(action,id)`);
    });
    this.setState("instance_id", instanceId);
  }
  hasLegacyGroups() {
    return !!this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='groups'");
  }
  pruneQueryHistory() {
    this.run("DELETE FROM query_history WHERE updated_at <= ?", now() - 30 * 86400);
  }
  get<T = Record<string, any>>(
    sql: string,
    ...params: unknown[]
  ): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
  all<T = Record<string, any>>(sql: string, ...params: unknown[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }
  run(sql: string, ...params: unknown[]) {
    return this.db.prepare(sql).run(...params);
  }
  transaction<T>(operation: () => T): T {
    return this.db.transaction(operation).immediate();
  }
  state<T>(key: string): T | undefined {
    const row = this.get<{ value: string }>(
      "SELECT value FROM state WHERE key=?",
      key,
    );
    return row ? (JSON.parse(row.value) as T) : undefined;
  }
  setState(key: string, value: unknown) {
    this.run(
      "INSERT INTO state VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      key,
      JSON.stringify(value),
    );
  }
  member(memberId: string): Member | undefined {
    const row = this.get(
      "SELECT id,username,is_admin,disabled FROM members WHERE id=?",
      memberId,
    );
    return row
      ? {
          id: row.id,
          username: row.username,
          is_admin: !!row.is_admin,
          disabled: !!row.disabled,
        }
      : undefined;
  }
  initialized(): boolean {
    return !!this.get("SELECT id FROM members LIMIT 1");
  }
  role(member: Member, cid: string): Role | undefined {
    const direct = member.is_admin ? null : this.get<{ role: Role }>(
      "SELECT role FROM grants WHERE user_id=? AND connection_id=?", member.id, cid,
    )?.role ?? null;
    return connectionRole(member.is_admin, direct) ?? undefined;
  }
  effectiveGrants(connection: ConnectionRow): EffectiveGrant[] {
    const rows = this.all<{
      id: string; username: string; is_admin: number; disabled: number; role: Role | null;
    }>(`SELECT m.id,m.username,m.is_admin,m.disabled,g.role
        FROM members m LEFT JOIN grants g ON g.user_id=m.id AND g.connection_id=?
        ORDER BY m.username`, connection.id);
    return rows.map(member => {
      const inherited = !!member.is_admin, direct = member.role;
      const role = member.disabled ? null : connectionRole(inherited, direct);
      return {
        user_id: member.id,
        username: member.username,
        disabled: !!member.disabled,
        direct_role: direct,
        inherited_role: inherited ? "admin" : null,
        source: inherited ? "platform_admin" : direct ? "direct" : "none",
        effective_role: role,
        read_only: !!connection.read_only,
        can_write: !connection.read_only && (role === "editor" || role === "admin"),
      };
    });
  }
  access(
    member: Member,
    cid: string,
    minimum: Role = "reader",
  ): { connection: ConnectionRow; role: Role } {
    if (member.disabled)
      throw new AppError(401, "MEMBER_DISABLED", "账号已停用。");
    const connection = this.get<ConnectionRow>(
        "SELECT * FROM connections WHERE id=?",
        cid,
      ),
      role = this.role(member, cid);
    if (!connection || !role)
      throw new AppError(404, "CONNECTION_NOT_FOUND", "连接不存在或未获授权。");
    if (
      ["reader", "editor", "admin"].indexOf(role) <
      ["reader", "editor", "admin"].indexOf(minimum)
    )
      throw new AppError(403, "FORBIDDEN", "此操作需要更高的连接权限。");
    return { connection, role };
  }
  // Recovery cannot prove whether a commit reached MongoDB before the service stopped.
  recoverTransactions() {
    this.run(`INSERT INTO audit(actor_id,connection_id,action,database_name,outcome,created_at,transaction_id,transaction_status,reason,connection_label)
      SELECT a.actor_id,a.connection_id,'transaction.end',a.database_name,'unknown',?,a.transaction_id,'unknown','restart',a.connection_label
      FROM audit a WHERE a.action='transaction.start' AND a.transaction_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM audit e WHERE e.transaction_id=a.transaction_id AND e.action='transaction.end')`, now());
  }
  audit(
    actor: string | null,
    cid: string | null,
    action: string,
    database: string | null = null,
    outcome = "succeeded",
    fields: AuditFields = {},
  ) {
    this.run(
      `INSERT INTO audit(actor_id,connection_id,action,database_name,outcome,created_at,
        transaction_id,collection_name,affected_count,transaction_status,reason,file_event,connection_label)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,
          (SELECT json_object('name',name,'environment',
            json(CASE WHEN environment_name IS NOT NULL AND environment_color IS NOT NULL
              THEN json_object('name',environment_name,'color',environment_color) END))
            FROM connections WHERE id=?))`,
      actor,
      cid,
      action,
      database,
      outcome,
      now(),
      fields.transaction_id ?? null,
      fields.collection_name ?? null,
      fields.affected_count ?? null,
      fields.transaction_status ?? null,
      fields.reason ?? null,
      fields.file_event ?? null,
      cid,
    );
  }
  saveTask(task: Task) {
    const previous = this.get<{ payload: string }>(
      "SELECT payload FROM tasks WHERE id=?",
      task.id,
    );
    if (previous && JSON.parse(previous.payload).cancel_requested)
      task.cancel_requested = true;
    if (task.cancel_requested && ["queued", "running"].includes(task.state))
      task.state = "cancelling";
    task.updated_at = now();
    this.run(
      "INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,payload=excluded.payload,updated_at=excluded.updated_at",
      task.id,
      task.connection_id,
      task.actor_id,
      task.kind,
      task.state,
      JSON.stringify(task),
      task.created_at,
      task.updated_at,
    );
  }
  task(cid: string, taskId: string): Task {
    const row = this.get<{ payload: string }>(
      "SELECT payload FROM tasks WHERE id=? AND connection_id=?",
      taskId,
      cid,
    );
    if (!row) throw new AppError(404, "TASK_NOT_FOUND", "任务不存在。");
    return JSON.parse(row.payload) as Task;
  }
  tasks(cid?: string, kind?: string): Task[] {
    return this.all<{ payload: string }>(
      "SELECT payload FROM tasks WHERE (? IS NULL OR connection_id=?) AND (? IS NULL OR kind=?) ORDER BY created_at DESC LIMIT 100",
      cid ?? null,
      cid ?? null,
      kind ?? null,
      kind ?? null,
    ).map((r) => JSON.parse(r.payload) as Task);
  }
  unfinished(kind: string): Task[] {
    return this.all<{ payload: string }>(
      "SELECT payload FROM tasks WHERE kind=? AND state IN ('queued','running','cancelling')",
      kind,
    ).map((r) => JSON.parse(r.payload));
  }
  activeTaskCount(): number {
    return this.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM tasks WHERE state IN ('queued','running','cancelling')",
    )!.count;
  }
  pendingReviewCount() {
    // Service-local aggregate only. Do not send actor, connection or operation
    // identifiers to the desktop host. Running work has its own counters.
    return this.get<{n:number}>(`SELECT
      (SELECT COUNT(*) FROM operations WHERE resolved=0 AND state NOT IN ('queued','running')
        AND (state IN ('queued','running','unknown','partial') OR receipt=1)) +
      (SELECT COUNT(*) FROM tasks WHERE state IN ('needs_verification','needs_recovery','unknown')) AS n`)!.n;
  }
  activeOperationCount() {
    return this.get<{ count: number }>("SELECT COUNT(*) AS count FROM operations WHERE state IN ('queued','running')")!.count;
  }
  assertIdle(cid?: string): void {
    if (this.get("SELECT 1 FROM operations WHERE (? IS NULL OR connection_id=?) AND state IN ('queued','running') LIMIT 1", cid ?? null, cid ?? null))
      throw new AppError(409, "OPERATIONS_ACTIVE", "仍有数据库操作等待执行、执行中或批量结果未读取，请先处理。");
    const row = this.get(
      "SELECT id FROM tasks WHERE (? IS NULL OR connection_id=? OR json_extract(payload,'$.config_id')=?) AND state IN ('queued','running','cancelling','needs_verification','needs_recovery','unknown') LIMIT 1",
      cid ?? null,
      cid ?? null,
      cid ?? null,
    );
    if (row)
      throw new AppError(
        409,
        "TASK_BUSY",
        "存在未完成或待核对、待恢复的任务，请先处理。",
      );
  }
  close() {
    this.db.close();
  }
}
