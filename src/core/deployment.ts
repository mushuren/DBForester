import type { Document, MongoClient } from "mongodb";
import { deploymentReason, deploymentRequirement, needsShardProbe, type Deployment } from "../shared/deployment.js";
import { commandEntry } from "./catalog.js";
import { AppError } from "./errors.js";

export const topology = (hello: Document) =>
  hello.msg === "isdbgrid" ? "sharded" : hello.setName ? "replica_set" : "standalone";

export async function deployment(client: MongoClient, hello: Document, probeShard = true): Promise<Deployment> {
  const admin = client.db("admin");
  const metadata: Record<string,Document> = await admin.command({ listCommands: 1 })
    .then(result => result.commands ?? {}).catch(() => ({}));
  const commands = Object.keys(metadata);
  // Reads such as find can run on a secondary with a read-preference override.
  const primaryOnly = hello.isWritablePrimary === false
    ? commands.filter(name => metadata[name]?.secondaryOk === false && !metadata[name]?.secondaryOverrideOk)
    : undefined;
  const shard = probeShard && hello.setName
    ? await admin.command({ shardingState: 1 }).then(result => result.enabled === true && !!result.shardName).catch(() => undefined)
    : undefined;
  return { topology: topology(hello), commands, shard, ...(primaryOnly?.length ? {primaryOnly} : {}),
    writable: hello.isWritablePrimary, uninitialized: hello.isreplicaset === true && !hello.setName };
}

export async function requireDeployment(client: MongoClient, command: Document) {
  const requirement = deploymentRequirement(command, name => {
    const entry = commandEntry(name);
    return entry && { name, target: entry.target, status: entry.status };
  });
  if (!requirement) return;
  const hello = await client.db("admin").command({ hello: 1 }).catch(() => {
    throw new AppError(503, "DEPLOYMENT_UNKNOWN", "无法核实目标部署，命令未发送。请检查连接后重试。");
  });
  const caps = await deployment(client, hello, needsShardProbe(requirement.name));
  const reason = deploymentReason(requirement, caps);
  if (reason) throw new AppError(422, "DEPLOYMENT_UNSUPPORTED", reason);
}
