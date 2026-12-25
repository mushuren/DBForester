export const foregroundMS = 30_000;
export const defaultTimeouts = { query: 30, write: 120, structure: 300 };
export type CommandTimeouts = typeof defaultTimeouts;
export type CommandClass = keyof CommandTimeouts;

const structural = new Set([
  "create", "drop", "dropDatabase", "collMod", "renameCollection", "createIndexes", "dropIndexes",
  "createSearchIndexes", "dropSearchIndex", "updateSearchIndex", "setIndexCommitQuorum", "reIndex",
  "compact", "compactStructuredEncryptionData", "convertToCapped", "cloneCollectionAsCapped",
  "shardCollection", "reshardCollection", "unshardCollection", "refineCollectionShardKey",
  "commitReshardCollection", "abortReshardCollection", "cleanupReshardCollection", "abortUnshardCollection",
  "configureCollectionBalancing", "updateZoneKeyRange", "addShardToZone", "removeShardFromZone",
  "enableSharding", "moveCollection", "movePrimary", "moveChunk", "moveRange", "mergeChunks",
  "mergeAllChunksOnShard", "addShard", "removeShard", "split", "setFeatureCompatibilityVersion",
  "replSetInitiate", "replSetReconfig", "replSetResizeOplog",
  "transitionFromDedicatedConfigServer", "transitionToDedicatedConfigServer",
]);

export function commandClass(name: string, read: boolean, pipeline?: unknown): CommandClass {
  if (read) return "query";
  // $out replaces the collection. $merge only writes the selected documents.
  const replacement = name === "aggregate" && Array.isArray(pipeline) && pipeline.some(stage =>
    stage && typeof stage === "object" && Object.hasOwn(stage, "$out"));
  return structural.has(name) || replacement ? "structure" : "write";
}
