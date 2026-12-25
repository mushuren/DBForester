import { productName } from "./brand.js";
import type { Role } from "./contracts.js";
import { routerRequired, type Deployment } from "./deployment.js";

export type PermissionState = "available" | "partial" | "denied" | "readonly" | "unsupported" |
  "checking" | "unknown" | "failed";
export interface Decision {
  state: PermissionState;
  reason?: string;
  required?: string[];
}
export interface Capabilities extends Deployment {
  transactions: { supported: boolean; reason?: string };
  sessions: boolean;
  warning: string;
  version?: string;
  nodes: string[];
}

export interface ResourceRef { database: string; collection: string }
export interface PermissionContext extends ResourceRef {
  role: Role;
  read_only: boolean;
  status: "checking" | "confirmed" | "unknown" | "failed";
  reason?: string;
  deployment?: Capabilities;
  // Project only the checks supported by the tool on explicitly requested targets.
  checks: (ResourceRef & { allowed: string[]; has_database_grant?: boolean })[];
}
export interface PermissionReport extends PermissionContext {
  connection_id: string;
  runtime_revision: number;
  node: string;
  detected_at: number;
  resource_revision?: string;
  cache_for_ms?: number;
  previous_at?: number;
  operations: Record<Feature, Decision>;
  identity?: {
    users: { user: string; db: string }[];
    roles: { role: string; db: string }[];
    privileges: { resource: object; actions: string[] }[];
  };
}


// Only these commands alter authentication or the server's authorization cache.
// In particular usersInfo, rolesInfo and connectionStatus are plain reads.
const authorizationCommands = new Set([
  "createUser", "updateUser", "dropUser", "dropAllUsersFromDatabase",
  "grantRolesToUser", "revokeRolesFromUser", "createRole", "updateRole", "dropRole",
  "dropAllRolesFromDatabase", "grantRolesToRole", "revokeRolesFromRole",
  "grantPrivilegesToRole", "revokePrivilegesFromRole", "invalidateUserCache",
]);
export const changesAuthorization = (name: string) => authorizationCommands.has(name);

export interface Requirement {
  scope: "cluster" | "all" | "database" | "collection";
  action: string;
  database?: string;
  collection?: string;
  // Present only on changeOwn* alternatives, never on a serialized decision.
  ownUser?: string;
}
export const cluster = (action: string): Requirement => ({ scope: "cluster", action });
export const allDatabases = (action: string): Requirement => ({ scope: "all", action });
export const database = (action: string, db?: string): Requirement => ({ scope: "database", action, database: db });
export const collection = (action: string, db?: string, coll?: string): Requirement =>
  ({ scope: "collection", action, database: db, collection: coll });

export interface Rule {
  minimum?: Role;
  authorizedListing?: string;
  write?: boolean;
  // Every entry is required. Inner lists describe alternative grants for one check.
  needs?: (Requirement | Requirement[])[];
  unsupported?: string;
  uncertain?: string;
  primary?: boolean;
}

export const blocked = (d?: Decision) => d && ["denied", "readonly", "unsupported", "checking"].includes(d.state)
  ? d.reason : undefined;
export const permitted: Decision = { state: "available" };
const checking: Decision = { state: "checking", reason: "正在检测访问权限，请稍候。" };

export function requirementTarget(c: ResourceRef, n: Requirement): ResourceRef {
  if (n.scope === "cluster" || n.scope === "all") return { database: "", collection: "" };
  return { database: n.database ?? c.database, collection: n.scope === "database" ? "" : n.collection ?? c.collection };
}

export function relatedTargets(target: ResourceRef, rule: Rule) {
  return (rule.needs ?? []).flat().map(n => requirementTarget(target, n))
    .filter(ref => ref.database && (ref.database !== target.database || (ref.collection && ref.collection !== target.collection)));
}

function targetLabel(c: ResourceRef, n: Requirement) {
  const ref = requirementTarget(c, n);
  if (n.scope === "cluster") return "集群";
  if (n.scope === "all") return "所有数据库";
  return ref.database ? ref.database + (ref.collection ? "." + ref.collection : "") : "当前目标";
}

function check(c: PermissionContext, n: Requirement): boolean | undefined {
  const ref = requirementTarget(c, n);
  const target = c.checks.find(item => (!ref.database || item.database === ref.database) &&
    (!ref.collection || item.collection === ref.collection));
  if (!target) return;
  const allowed = target.allowed.includes(n.scope + "/" + n.action);
  // Absence of a target is not evidence against a collection-specific grant.
  if (!allowed && ((n.scope === "collection" && !ref.collection) ||
    ((n.scope === "database" || n.scope === "collection") && !ref.database))) return;
  if (allowed && n.ownUser !== undefined) {
    const identity = (c as Partial<PermissionReport>).identity;
    if (!identity || !n.ownUser) return;
    return identity.users.some(u => u.user === n.ownUser && u.db === ref.database);
  }
  return allowed;
}

// Direct-shard restrictions apply to application data, not to local
// maintenance, user management or diagnostic commands. Some system namespaces
// are readable on a shard, except for distributed config collections.
const routedCollections = new Set([
  "changelog","chunks","collections","databases","mongos","placementHistory","shards","system.sessions","tags","version",
]);
const routedActions = new Set([
  "find","insert","remove","update","listCollections","dbStats","collStats","indexStats","createCollection","dropCollection",
  "createIndex","dropIndex","listIndexes","collMod","dropDatabase","renameCollectionSameDB","changeStream",
  "validate","convertToCapped","planCacheRead","planCacheWrite","planCacheIndexFilter","reIndex",
]);
function requiresRouter(c: ResourceRef, n: Requirement) {
  if (!routedActions.has(n.action)) return false;
  const target = requirementTarget(c,n);
  if (n.action === "find" && ["local","admin","config"].includes(target.database))
    return target.database === "config" && routedCollections.has(target.collection);
  return true;
}

export function decide(c: PermissionContext, rule: Rule): Decision {
  const needs = rule.needs ?? [];
  const required = needs.map(item => [item].flat().map(n => n.action + "（" + targetLabel(c, n) + "）").join(" 或 "));
  const result = (state: PermissionState, reason: string): Decision => ({ state, reason, required });
  if (rule.unsupported) return result("unsupported", rule.unsupported);
  if (c.deployment?.directShardRestricted && (rule.authorizedListing ||
      needs.some(item => [item].flat().every(n => requiresRouter(c,n)))))
    return result("unsupported", routerRequired);
  if (rule.primary && c.deployment?.writable === false) return result("unsupported", "当前目标不可写，请选择主节点。");
  if (rule.write && c.read_only) return result("readonly", "当前连接已开启只读保护，无法执行写入。");
  if (c.role !== "admin" && rule.minimum === "admin")
    return result("denied", `此操作需要 ${productName} 连接管理员权限。`);
  if (c.role === "reader" && (rule.write || rule.minimum === "editor"))
    return result("denied", `此操作需要 ${productName} 连接编辑或管理员权限。`);
  if (rule.authorizedListing &&
      c.checks.find(r=>r.database===rule.authorizedListing)?.has_database_grant===false)
    return result("denied", "当前账号在数据库 " + rule.authorizedListing + " 中没有可列出的授权资源。");
  if ((needs.length || rule.authorizedListing) && c.status !== "confirmed") {
    if (c.status === "checking") return checking;
    return result(c.status, c.reason ?? "暂时无法确认此操作的权限，可重新检测。");
  }
  let uncertain = rule.uncertain;
  const missing: string[] = [];
  for (const [i, item] of needs.entries()) {
    const alternatives = [item].flat().map(n => check(c, n));
    if (alternatives.includes(true)) continue;
    if (alternatives.includes(undefined)) {
      const self = [item].flat().some((n, j) => n.ownUser !== undefined && alternatives[j] === undefined);
      uncertain ??= self ? "本人权限仅适用于当前认证账号，执行时由 MongoDB 核验。" : "请核对操作目标，当前权限未确认。";
    } else missing.push(required[i]);
  }
  if (missing.length) return result("denied", "当前数据库账号缺少 " + missing.join("、") + " 权限。");
  if (uncertain) return result("unknown", uncertain);
  return required.length ? { state: "available", required } : permitted;
}

export function summarize(results: Decision[]): Decision {
  if (!results.length) return { state: "unknown", reason: "暂无检测结果。" };
  if (results.every(item => item.state === results[0].state)) return results[0];
  const loading = results.find(item => item.state === "checking");
  if (loading) return loading;
  if (results.some(item => item.state === "available" || item.state === "partial")) return { state: "partial" };
  return results.find(item => !blocked(item)) ?? results[0];
}

const read = (action: string): Rule => ({ needs: [collection(action)] });
const edit = (action: string): Rule => ({ ...read(action), write: true, primary: true });
const manage = (action: string): Rule => ({ ...edit(action), minimum: "admin" });
const principal = (action: string, write = false): Rule => ({ minimum: "admin", write, primary: write, needs: [database(action)] });
export function featureRules(c: PermissionContext) {
  const caps = c.deployment;
  const unavailable = caps ? undefined : "暂时无法确认部署能力。";
  return {
    find: read("find"), insert: edit("insert"), update: edit("update"), remove: edit("remove"),
    listCollections: { needs: [database("listCollections")] },
    dbStats: { needs: [database("dbStats")] },
    collStats: read("collStats"),
    create: { minimum: "admin", write: true, primary: true,
      needs: [[collection("createCollection"), collection("insert")]] },
    collMod: manage("collMod"), drop: manage("dropCollection"),
    rename: { minimum: "admin", write: true, primary: true, needs: [database("renameCollectionSameDB")] },
    dropDatabase: { minimum: "admin", write: true, primary: true, needs: [database("dropDatabase")] },
    listIndexes: read("listIndexes"), createIndex: manage("createIndex"), dropIndex: manage("dropIndex"),
    indexStats: read("indexStats"), validate: { ...read("validate"), minimum: "admin" },
    viewUser: principal("viewUser"), viewRole: principal("viewRole"),
    createUser: principal("createUser", true), dropUser: principal("dropUser", true),
    createRole: principal("createRole", true), dropRole: principal("dropRole", true),
    grantRole: principal("grantRole", true), revokeRole: principal("revokeRole", true),
    serverStatus: { needs: [cluster("serverStatus")] },
    replSetGetStatus: { needs: [cluster("replSetGetStatus")], uncertain: unavailable,
      unsupported: caps && caps.topology !== "replica_set" ? "此操作需要直连副本集成员。" : undefined },
    listShards: { needs: [cluster("listShards")], uncertain: unavailable,
      unsupported: caps && caps.topology !== "sharded" ? "此操作需要连接分片集群的 mongos 路由。" : undefined },
    session: { uncertain: unavailable, unsupported: caps?.sessions === false ? "当前部署不支持逻辑会话。" : undefined },
    transaction: { minimum: "admin", write: true, primary: true, uncertain: unavailable,
      unsupported: caps?.transactions.supported === false ? caps.transactions.reason : undefined },
    changeStream: { needs: c.collection ? [collection("find"), collection("changeStream")] : [database("find"), database("changeStream")], uncertain: unavailable,
      unsupported: caps?.topology === "standalone" ? "变更订阅需要副本集或分片集群。" : undefined },
    tasks: { minimum: "admin" },
  } satisfies Record<string, Rule>;
}
export type Feature = keyof ReturnType<typeof featureRules>;
export function featureDecisions(c: PermissionContext) {
  return Object.fromEntries(Object.entries(featureRules(c)).map(([key, rule]) => [key, decide(c, rule)])) as Record<Feature, Decision>;
}
