import { BSON, type Document, type MongoClient } from "mongodb";
import type { Evidence } from "../shared/operations.js";
import type { Vault } from "./security.js";

/** Only an encrypted lookup key and keyed BSON fingerprints survive a restart.
 * An observation describes current data. It cannot determine who wrote them. */
interface Probe {
  kind: "document" | "collection" | "shard" | "index" | "rename";
  node?: string;
  database: string;
  collection: string;
  key?: string;
  expected?: string;
  original?: string;
  destination?: string;
}
const digest = (vault: Vault, value: Document) => vault.operationDigest(BSON.serialize(value));
function documentDigest(vault: Vault, value: Document) {
  // MongoDB stores _id first. Preserve all other key order and BSON types.
  return digest(vault, { _id: value._id, ...value });
}
function namespace(value: string) {
  const dot = value.indexOf(".");
  return dot > 0 && value.length > dot + 1
    ? { database: value.slice(0, dot), collection: value.slice(dot + 1) } : undefined;
}

export function prepareProbe(vault: Vault, database: string, command: Document, node?: string): Probe | undefined {
  const name = Object.keys(command)[0], collection = command[name];
  if (typeof collection !== "string" || !collection || collection.length > 255) return;
  const base = { database, collection, node };
  if (name === "create" || name === "drop") return { kind: "collection", ...base };
  if (name === "renameCollection" && typeof command.to === "string") {
    const source = namespace(collection);
    if (source && namespace(command.to)) return { kind: "rename", ...source, node, destination: command.to };
  }
  if (["shardCollection", "reshardCollection"].includes(name) && command.key) {
    const source = namespace(collection);
    if (source) return { kind: "shard", ...source, node, expected: digest(vault, { key: command.key }) };
  }
  if (name === "createIndexes" && command.indexes?.length === 1) {
    const index = command.indexes[0];
    if (typeof index?.name === "string" && index.key)
      return { kind: "index", ...base, key: index.name, expected: digest(vault, { key: index.key }) };
  }
  let expected: Document | undefined, original: Document | undefined, id: unknown;
  if (name === "insert" && command.documents?.length === 1) {
    expected = command.documents[0];
    id = expected?._id;
  } else if (name === "update" && command.updates?.length === 1) {
    const update = command.updates[0];
    if (!update || update.multi || update.upsert || !update.u || Array.isArray(update.u) ||
        Object.keys(update.u).some(key => key.startsWith("$"))) return;
    id = update.q?._id;
    expected = { _id: id, ...update.u };
    const expr = update.q?.$expr, equals = (expr?.$cond?.[0] ?? expr)?.$eq;
    if (equals?.[0] === "$$ROOT") original = equals[1]?.$literal;
  } else if (name === "delete" && command.deletes?.length === 1 && Number(command.deletes[0]?.limit) === 1) {
    id = command.deletes[0].q?._id;
  } else return;
  if (id === undefined || Array.isArray(id) ||
      (id && typeof id === "object" && Object.keys(id).some(key => key.startsWith("$")))) return;
  const key = BSON.serialize({ id });
  if (key.length > 4096) return;
  return { kind: "document", ...base, key: Buffer.from(key).toString("base64"),
    expected: expected && documentDigest(vault, expected), original: original && documentDigest(vault, original) };
}

export async function observe(vault: Vault, client: MongoClient, probe: Probe): Promise<Evidence> {
  const { kind, database, collection, key } = probe;
  const db = client.db(database, { readPreference: "primary" });
  if (kind === "document") {
    const { id } = BSON.deserialize(Buffer.from(key!, "base64"), { promoteValues: false });
    const rows = await db.collection(collection).find({ _id: { $eq: id } },
      { limit: 2, collation: { locale: "simple" }, promoteValues: false }).toArray();
    if (rows.length === 0) return "absent";
    if (rows.length !== 1) return "manual";
    const actual = documentDigest(vault, rows[0]);
    if (actual === probe.expected) return "expected";
    if (actual === probe.original) return "original";
    return probe.expected ? "different" : "present";
  }
  if (kind === "shard") {
    const meta = await client.db("config", { readPreference: "primary" }).collection<Document>("collections")
      .findOne({ _id: database + "." + collection } as Document, { projection: { key: 1, unsplittable: 1 } });
    if (!meta || meta.unsplittable) return "absent";
    return digest(vault, { key: meta.key }) === probe.expected ? "metadata" : "different";
  }
  if (kind === "index") {
    const item = (await db.collection(collection).listIndexes().toArray()).find(row => row.name === key);
    return !item ? "absent" : digest(vault, { key: item.key }) === probe.expected ? "metadata" : "different";
  }
  const exists = await db.listCollections({ name: collection }, { nameOnly: true }).hasNext();
  if (kind === "rename") {
    const to = namespace(probe.destination!)!;
    const dest = await client.db(to.database, { readPreference: "primary" })
      .listCollections({ name: to.collection }, { nameOnly: true }).hasNext();
    return !exists && dest ? "metadata" : "different";
  }
  return exists ? "present" : "absent";
}
