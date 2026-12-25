import { Type, type Static } from "@sinclair/typebox";
import type { Member } from "../shared/contracts.js";
import type { Store } from "../core/store.js";
import { AppError } from "../core/errors.js";

const key = Type.Optional(Type.String({ minLength: 1, maxLength: 1024 }));
export const AuditQuery = Type.Object({
  paged: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
  cursor: Type.Optional(Type.String({ maxLength: 48 })),
  from: Type.Optional(Type.Number()), to: Type.Optional(Type.Number()),
  actor_id: key, connection_id: key, database: key, collection: key,
  action: key, outcome: key, transaction_status: key, transaction_id: key,
  timeline: Type.Optional(Type.Boolean()), facets: Type.Optional(Type.Boolean()),
});

function invalid(): never {
  throw new AppError(400, "AUDIT_FILTER", "请核对审计时间、事务编号和分页位置。");
}

export function auditPage(store: Store, member: Member, q: Static<typeof AuditQuery>) {
  if ((q.timeline && !q.transaction_id) || (q.from !== undefined && q.to !== undefined && q.from >= q.to)) invalid();
  const limit = q.limit ?? (Object.keys(q).length ? 20 : 100);
  const visibility = member.is_admin ? "1" : "actor_id=?";
  const actor = member.is_admin ? [] : [member.id];
  const latest = store.get("SELECT max(id) AS id FROM audit WHERE " + visibility, ...actor)?.id ?? 0;
  let upper = latest, after: number | undefined;
  if (q.cursor !== undefined) {
    if (!/^\d+:\d+$/.test(q.cursor)) invalid();
    [upper, after] = q.cursor.split(":").map(Number);
    if (!Number.isSafeInteger(upper) || !Number.isSafeInteger(after) || after < 0 || after > upper || upper > latest) invalid();
  }
  // Freeze the transaction disposition too. A commit arriving between pages
  // must not move old rows into or out of the selected status.
  const where = ["a.id<=?"];
  const params: (number|string)[] = [upper, ...actor, upper];
  if (!member.is_admin) { where.push("a.actor_id=?"); params.push(member.id); }
  function add(clause: string, value?: string | number) {
    if (value !== undefined) { where.push(clause); params.push(value); }
  }
  if (after) add(q.timeline ? "a.id>?" : "a.id<?", after);
  add("a.created_at>=?", q.from);
  add("a.created_at<?", q.to);
  add("a.actor_id=?", q.actor_id);
  add("a.connection_id=?", q.connection_id);
  add("a.database_name=?", q.database);
  add("a.collection_name=?", q.collection);
  add("a.action=?", q.action);
  add("a.outcome=?", q.outcome);
  add("a.transaction_id=?", q.transaction_id);
  const status = "CASE WHEN a.transaction_id IS NOT NULL THEN COALESCE(e.transaction_status,'active') END";
  add(status + "=?", q.transaction_status);
  const records = store.all(`SELECT a.id,a.actor_id,a.connection_id,a.action,a.database_name,a.outcome,a.created_at,
     a.transaction_id,a.collection_name,a.affected_count,a.file_event,${status} AS transaction_status,e.reason
     ${member.is_admin ? ", a.connection_label" : ""}
     FROM audit a LEFT JOIN audit e ON e.transaction_id=a.transaction_id AND e.action='transaction.end'
     AND e.id<=? ${member.is_admin ? "" : "AND e.actor_id=?"}
     WHERE ${where.join(" AND ")} ORDER BY a.id ${q.timeline ? "ASC" : "DESC"} LIMIT ?`, ...params, limit + 1);
  const more = records.length > limit;
  if (more) records.pop();
  const distinct = (column: "action"|"actor_id"|"connection_id"|"outcome") =>
    store.all(`SELECT DISTINCT ${column} AS value FROM audit WHERE ${visibility}
      AND id<=? AND ${column} IS NOT NULL ORDER BY value`, ...actor, upper).map(row => row.value as string);
  // Never reconstruct a legacy target from a connection's current name.
  const labels = q.facets && member.is_admin
    ? store.all(`SELECT DISTINCT connection_id,connection_label FROM audit
        WHERE id<=? AND connection_label IS NOT NULL`,upper)
      .map(row=>({id:row.connection_id,...JSON.parse(row.connection_label)}))
    : undefined;
  return {
    records:records.map(row=>({...row,
      connection_label:row.connection_label?JSON.parse(row.connection_label):undefined,
      file_event:row.file_event?JSON.parse(row.file_event):undefined})),
    first_cursor: upper + ":0", as_of_id: upper, has_more: more,
    next_cursor: more ? upper + ":" + records.at(-1)!.id : null,
    ...(q.facets ? { facets: { labels, actions: distinct("action"), actors: distinct("actor_id"),
      connections: distinct("connection_id"), outcomes: distinct("outcome") } } : {}),
  };
}
