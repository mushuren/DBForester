import type { MongoClient } from "mongodb";
import type { Member, Role } from "../shared/contracts.js";
import { featureDecisions, type Capabilities, type PermissionContext, type PermissionReport, type ResourceRef } from "../shared/permissions.js";
import { deployment, topology } from "./deployment.js";
import { actionsOn, hasDatabaseGrant, type Authorization, type ProbeKey, type ProbeResult } from "./permission-probe.js";
import { AppError, directShardError } from "./errors.js";
import type { Document } from "mongodb";

export function transactionSupport(hello: Document) {
  const kind = topology(hello);
  if (kind === "standalone")
    return { supported:false, reason:"单机实例不支持事务，请使用副本集或分片集群。" };
  if (!(Number(hello.logicalSessionTimeoutMinutes) > 0))
    return { supported:false, reason:"当前实例不支持逻辑会话，无法启动事务。" };
  if (!(Number(hello.maxWireVersion) >= (kind === "sharded" ? 8 : 7)))
    return { supported:false, reason:"当前部署版本不支持事务。" };
  return { supported:true };
}

// hello alone cannot distinguish a replica set from a shard. Some accounts
// cannot inspect shardingState, and a one-shard deployment may still allow
// direct operations. Check only an authorized name list, with no matching
// names. Only MongoDB's explicit router-required error confirms the restriction.
async function restrictedShard(client: MongoClient, auth: Authorization) {
  if (can(auth, "issueDirectShardOperations")) return false;
  const resource = auth.privileges.find(({ resource:r, actions }) =>
    actions.length && "db" in r && r.db && !["config","admin","local"].includes(r.db))?.resource;
  const db = resource && "db" in resource ? resource.db : "admin";
  if (!db || !hasDatabaseGrant(auth, db)) return false;
  try {
    await client.db(db).command({
      listCollections: 1, authorizedCollections: true, nameOnly: true, filter: { name: { $in: [] } },
    }, { timeoutMS: 3000 });
    return false;
  } catch (error) {
    return directShardError(error);
  }
}

export async function readCapabilities(client: MongoClient, probe?: ProbeResult): Promise<Capabilities> {
  const admin = client.db("admin");
  const hello = await admin.command({ hello: 1 }, { timeoutMS: 5000 });
  const info = await admin.command({ buildInfo: 1 }, { timeoutMS: 5000 }).catch(() => undefined);
  const canCheckShard = probe?.status !== "confirmed" || can(probe.authorization, "shardingState");
  const caps = await deployment(client, hello, canCheckShard);
  if (caps.topology === "replica_set" && caps.shard !== false && probe?.status === "confirmed" &&
      await restrictedShard(client, probe.authorization)) {
    caps.shard = true;
    caps.directShardRestricted = true;
  }
  return {
    ...caps, version: info?.version, transactions: transactionSupport(hello),
    sessions: Number(hello.logicalSessionTimeoutMinutes) > 0,
    warning: caps.commands.length ? "服务器实现的命令不代表当前账号已获授权。" : "无法读取命令列表，操作权限将由服务器验证。",
    nodes: [...new Set<string>([...(hello.hosts ?? []), ...(hello.me ? [hello.me] : [])])],
  };
}

export function can(auth: Authorization, action: string) {
  const actions = actionsOn(auth, {cluster:true});
  return actions.has(action) || actions.has("anyAction");
}

// A member can see only the outcome of relevant action checks, never role names,
// unrelated namespaces, authentication databases or the raw grants behind them.
const scopes = {
  cluster: ("serverStatus shardingState listDatabases listShards addShard removeShard getShardMap getCmdLineOpts " +
    "getLog hostInfo connPoolStats top inprog killop killAnySession getParameter setParameter getClusterParameter " +
    "setClusterParameter getDefaultRWConcern setDefaultRWConcern replSetGetConfig replSetGetStatus replSetConfigure " +
    "replSetStateChange replSetResizeOplog invalidateUserCache appendOplogNote applyOps flushRouterConfig " +
    "transitionFromDedicatedConfigServer transitionToDedicatedConfigServer dropConnections fsync unlock logRotate " +
    "querySettings rotateCertificates setFeatureCompatibilityVersion setUserWriteBlockMode shutdown applicationMessage " +
    "enableSharding moveChunk checkMetadataConsistency changeStream find listSessions getAuditConfig setAuditConfig " +
    "compact issueDirectShardOperations viewUser cleanupOrphaned shardedDataDistribution auditConfigure queryStatsRead listSampledQueries").split(" "),
  all: "viewUser viewRole grantRole revokeRole find changeStream listCollections validate".split(" "),
  database: ("dbStats dbHash validate listCollections createUser dropUser viewUser changePassword changeCustomData createRole " +
    "changeOwnPassword changeOwnCustomData dropRole viewRole grantRole revokeRole setAuthenticationRestriction enableProfiler dropDatabase enableSharding " +
    "moveChunk renameCollectionSameDB find changeStream checkMetadataConsistency createCollection").split(" "),
  collection: ("find insert update remove bypassDocumentValidation collStats createCollection collMod dropCollection " +
    "listIndexes createIndex dropIndex indexStats validate changeStream compact convertToCapped reIndex " +
    "planCacheRead planCacheIndexFilter planCacheWrite analyzeShardKey clearJumboFlag enableSharding moveChunk " +
    "moveCollection refineCollectionShardKey reshardCollection splitChunk unshardCollection configureQueryAnalyzer " +
    "compactStructuredEncryptionData createSearchIndexes dropSearchIndex updateSearchIndex listSearchIndexes " +
    "checkMetadataConsistency").split(" "),
};

export function validateTargets(targets?: string): ResourceRef[] {
  if (!targets) return [];
  let rows: unknown;
  try { rows = JSON.parse(targets); } catch { /* Same safe message for all invalid inputs. */ }
  if (!Array.isArray(rows) || rows.length > 64 || rows.some(row => !Array.isArray(row) || row.length !== 2 ||
    row.some(value => typeof value !== "string" || value.length > 256 || value.includes("\0")) || !row[0]))
    throw new AppError(422, "INVALID_TARGETS", "请核对数据库和集合名称。");
  return rows.map(([database, collection]) => ({database,collection}));
}

function project(auth: Authorization, targets: ResourceRef[]) {
  const match = (scope: keyof typeof scopes, actions: Set<string>) => scopes[scope]
    .filter(action => actions.has("anyAction") || actions.has(action)).map(action => scope + "/" + action);
  const base = [...match("cluster", actionsOn(auth, {cluster:true})),
    ...match("all", actionsOn(auth, {db:"",collection:""}))];
  return targets.map(({database:db, collection}, index) => ({
    database:db, collection, has_database_grant:db ? hasDatabaseGrant(auth,db) : undefined, allowed: [
      ...(index === 0 ? base : []),
      ...match("database", actionsOn(auth, {db,collection:""})),
      ...match("collection", actionsOn(auth, {db,collection})),
    ],
  }));
}

export function permissionReport(key: ProbeKey, member: Member, role: Role, read_only: boolean,
  probe: ProbeResult, deployment: Capabilities | undefined, target: ResourceRef, related: ResourceRef[]): PermissionReport {
  const context: PermissionContext = {
    ...target, role, read_only, deployment, status: probe.status,
    checks: probe.status === "confirmed" ? project(probe.authorization, [target, ...related]) : [],
    ...(probe.status !== "confirmed" ? {reason:probe.reason, previous_at:probe.previous_at} : {}),
  };
  return {
    ...context, connection_id: key.cid, runtime_revision: key.revision, node: key.node ?? "",
    detected_at: probe.detected_at, operations: featureDecisions(context),
    ...(probe.status === "confirmed" && probe.resource_revision ? {resource_revision:probe.resource_revision} : {}),
    ...(member.is_admin && probe.status === "confirmed" ? { identity: probe.authorization } : {}),
  };
}
