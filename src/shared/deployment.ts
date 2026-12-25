/** Only execution restrictions belong here. Command visibility and account permissions are separate. */
export interface Deployment {
  topology: "standalone" | "replica_set" | "sharded";
  commands: string[];
  primaryOnly?: string[];
  uninitialized?: boolean;
  writable?: boolean;
  shard?: boolean;
  directShardRestricted?: boolean;
}

export const routerRequired = "当前直连分片成员，执行此操作需要连接分片集群的 mongos 路由。";

type Entry = { name: string; target?: string; status?: string };
const replicated = new Set([
  "analyzeShardKey", "configureQueryAnalyzer", "setDefaultRWConcern", "getDefaultRWConcern",
  "setClusterParameter", "setIndexCommitQuorum",
]);
const shardRestricted = new Set([
  "analyzeShardKey", "configureQueryAnalyzer", "setDefaultRWConcern", "getDefaultRWConcern", "setClusterParameter",
]);
export const needsShardProbe = (name: string) =>
  shardRestricted.has(name) || name === "cleanupOrphaned" || name === "flushRouterConfig";

const primary = new Set(["replSetStepDown", "replSetAbortPrimaryCatchUp", "cleanupOrphaned"]);

export function deploymentRequirement(command: unknown, lookup: (name: string) => Entry | undefined) {
  // Match the dispatched first key, including an edited template or explain wrapper.
  while (command && typeof command === "object" && !Array.isArray(command)) {
    const body = command as Record<string, unknown>, name = Object.keys(body)[0];
    if (name === "explain") {
      command = body.explain;
      continue;
    }
    const entry = lookup(name);
    if (!entry || entry.status !== "supported") return;
    if (name === "aggregate" && Array.isArray(body.pipeline) &&
        body.pipeline.some(stage => stage && typeof stage === "object" && "$shardedDataDistribution" in stage))
      return { name, target: "mongos" };
    // validate can be routed on supported versions. Only repair needs a standalone.
    if (name === "validate") return { name, target: body.repair ? "standalone" : "capability" };
    if (name === "getClusterParameter") return { name, target: "capability" };
    if (replicated.has(name)) return { name, target: "replicated" };
    if (entry.target === "any" && name !== "flushRouterConfig") return;
    return entry;
  }
}

export function deploymentReason(entry: Entry, caps: Deployment): string | undefined {
  const { name, target } = entry;
  const router = caps.topology === "sharded", member = caps.topology === "replica_set";
  if (target === "mongos" && !router)
    return name + " 需要连接分片集群的 mongos 路由。当前目标是" + (member ? "副本集节点。" : "单机实例。");
  if (target === "mongod" && router) return name + " 需要直连 mongod 节点，不能通过 mongos 执行。";
  if (target === "standalone" && (router || member)) return "修复集合需要连接单机实例。";
  if (shardRestricted.has(name) && caps.shard) return name + " 需要通过 mongos 执行，不能直连分片成员。";
  if (target === "replicated" && !router && !member) return name + " 需要副本集或分片集群。";
  if (name === "replSetInitiate") {
    if (!caps.uninitialized) return "初始化需要连接已启用副本集但尚未初始化的 mongod 节点。";
  } else if (target === "replica_member" && !member) return name + " 需要直连副本集成员。";
  if (["replSetFreeze", "replSetSyncFrom", "replSetMaintenance"].includes(name) && caps.writable)
    return name + " 需要连接副本集从节点。";
  if (primary.has(name) && caps.writable === false) return name + " 需要连接主节点。";
  if ((name === "cleanupOrphaned" || name === "flushRouterConfig") && !router && !caps.shard)
    return "当前目标未确认为分片成员，无法执行 " + name + "。";
  // A denied listCommands is not evidence that a command is missing.
  if (caps.commands.length && !caps.commands.includes(name)) return "当前目标节点未提供命令 " + name + "。";
}
