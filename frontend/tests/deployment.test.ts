import test from "node:test";
import assert from "node:assert/strict";
import { deploymentRequirement, deploymentReason, type Deployment } from "../../src/shared/deployment";

const standalone: Deployment = { topology: "standalone", commands: [] };
const replica: Deployment = { topology: "replica_set", commands: [] };
const router: Deployment = { topology: "sharded", commands: [] };

test("BUG-025 UI checks the edited first key and allows supported diagnostics", () => {
  const reason = (command: Record<string, unknown>, caps: Deployment, target = "any") => {
    const entry = deploymentRequirement(command, name => ({ name, target, status: "supported" }));
    return entry && deploymentReason(entry, caps);
  };
  for (const caps of [standalone, replica, { ...replica, shard: true }]) {
    assert.match(reason({ shardCollection: "db.c" }, caps, "mongos")!, /mongos/);
    assert.equal(reason({ serverStatus: 1 }, caps), undefined);
    assert.match(reason({ aggregate: 1, pipeline: [{ $shardedDataDistribution: {} }] }, caps)!, /mongos/);
  }
  assert.equal(reason({ listShards: 1 }, router, "mongos"), undefined);
  assert.equal(reason({ analyzeShardKey: "db.c" }, replica), undefined);
  assert.equal(reason({ validate: "db.c" }, router, "mongod"), undefined);
  assert.ok(reason({ validate: "db.c", repair: true }, replica, "mongod"));
  assert.equal(reason({ getClusterParameter: "*" }, standalone), undefined);
  assert.ok(reason({ getDefaultRWConcern: 1 }, { ...replica, shard: true }));
  assert.ok(reason({ configureQueryAnalyzer: "db.c" }, standalone));
  assert.ok(reason({ cleanupOrphaned: "db.c" }, replica, "mongod"));
  assert.ok(reason({ cleanupOrphaned: "db.c" }, { ...replica, shard: true, writable: false }, "mongod"));
  assert.equal(reason({ cleanupOrphaned: "db.c" }, { ...replica, shard: true, writable: true }, "mongod"), undefined);
  assert.equal(reason({ replSetInitiate: {} }, { ...standalone, uninitialized: true }, "replica_member"), undefined);
  assert.ok(reason({ replSetInitiate: {} }, replica, "replica_member"));
});
