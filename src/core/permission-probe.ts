import { randomUUID } from "node:crypto";
import type { MongoClient } from "mongodb";

type Resource = { cluster: true } | { anyResource: true } | { db: string; collection: string } |
  { db?: string; system_buckets: string };

export interface Authorization {
  users: { user: string; db: string }[];
  roles: { role: string; db: string }[];
  privileges: { resource: Resource; actions: string[] }[];
}

export type ProbeResult = { status: "confirmed"; detected_at: number; authorization: Authorization; resource_revision?: string } |
  { status: "unknown" | "failed"; detected_at: number; reason: string; previous_at?: number };

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const name = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function resource(value: unknown): Resource | undefined {
  if (!record(value)) return;
  const keys = Object.keys(value).length;
  if (keys === 1 && value.cluster === true) return { cluster: true };
  if (keys === 1 && value.anyResource === true) return { anyResource: true };
  if (keys === 1 && typeof value.system_buckets === "string") return { system_buckets: value.system_buckets };
  if (keys !== 2 || typeof value.db !== "string") return;
  if (typeof value.collection === "string") return { db: value.db, collection: value.collection };
  if (typeof value.system_buckets === "string") return { db: value.db, system_buckets: value.system_buckets };
}

// Whitelist the response fields, even for a platform administrator. Never retain the
// command response, an error document or credentials in the permission cache.
export function parseAuthorization(response: unknown): Authorization | undefined {
  if (!record(response) || !record(response.authInfo)) return;
  const { authenticatedUsers: users, authenticatedUserRoles: roles,
    authenticatedUserPrivileges: privileges } = response.authInfo;
  if (!Array.isArray(users) || !users.length || !Array.isArray(roles) || !Array.isArray(privileges)) return;
  const result: Authorization = { users: [], roles: [], privileges: [] };
  for (const entry of users) {
    if (!record(entry) || !name(entry.user) || !name(entry.db)) return;
    result.users.push({ user: entry.user, db: entry.db });
  }
  for (const entry of roles) {
    if (!record(entry) || !name(entry.role) || !name(entry.db)) return;
    result.roles.push({ role: entry.role, db: entry.db });
  }
  for (const entry of privileges) {
    if (!record(entry)) return;
    const target = resource(entry.resource);
    if (!target || !Array.isArray(entry.actions) || !entry.actions.every(name)) return;
    result.privileges.push({ resource: target, actions: [...new Set<string>(entry.actions)] });
  }
  return result;
}

export type Target = { cluster: true } | { db: string; collection: string };
export function matchesResource(grant: Resource, target: Target) {
  if ("anyResource" in grant) return true;
  if ("cluster" in grant) return "cluster" in target;
  if ("cluster" in target) return false;
  const { db, collection } = target;
  if (grant.db && grant.db !== db) return false;
  if ("system_buckets" in grant) {
    return collection.startsWith("system.buckets.") &&
      (!grant.system_buckets || collection === "system.buckets." + grant.system_buckets);
  }
  if (grant.collection) return grant.collection === collection;
  if (collection.startsWith("system.")) return false;
  return !!grant.db || (db !== "local" && db !== "config");
}

export function actionsOn(auth: Authorization, target: Target) {
  const actions = new Set<string>();
  for (const entry of auth.privileges) {
    if (matchesResource(entry.resource, target)) for (const action of entry.actions) actions.add(action);
  }
  return actions;
}

// Even a name-only, authorized list requires at least one grant on that DB.
// Cluster privileges alone (e.g. serverStatus) do not confer a namespace.
export function hasDatabaseGrant(auth:Authorization, db:string) {
  return auth.privileges.some(({resource,actions}) => {
    if (!actions.length || "cluster" in resource) return false;
    if ("anyResource" in resource) return true;
    if (resource.db) return resource.db === db;
    return "system_buckets" in resource || !!resource.collection || !["local","config"].includes(db);
  });
}

export const detectionTTL = 60_000;
export interface ProbeKey { cid: string; revision: number; node?: string }
interface Entry<T> {
  cid: string;
  expires: number;
  value?: T;
  pending?: Promise<T>;
}

// Revisions and selected nodes identify separate driver pools. No per-user decisions
// are stored here. Invalidation detaches an in-flight result from later callers.
export class DetectionCache<T> {
  private entries = new Map<string, Entry<T>>();
  constructor(private now = Date.now) {}

  get(key: ProbeKey, force: boolean, load: (old?: T) => Promise<T>): Promise<T> {
    const id = JSON.stringify([key.cid, key.revision, key.node ?? ""]);
    const current = this.entries.get(id);
    if (current?.pending) return current.pending;
    if (!force && current?.value !== undefined && this.now() < current.expires)
      return Promise.resolve(current.value);
    const entry: Entry<T> = current ?? { cid: key.cid, expires: 0 };
    this.entries.set(id, entry);
    entry.pending = load(entry.value).then(value => {
      entry.value = value;
      entry.expires = this.now() + detectionTTL;
      return value;
    }).catch(error => {
      entry.expires = 0;
      throw error;
    }).finally(() => {
      entry.pending = undefined;
    });
    return entry.pending;
  }

  remaining(key: ProbeKey, value: T) {
    const entry = this.entries.get(JSON.stringify([key.cid, key.revision, key.node ?? ""]));
    if (!entry || entry.value !== value || entry.pending) return 0;
    return Math.max(0, entry.expires - this.now());
  }

  invalidate(cid: string) {
    for (const [key, entry] of this.entries) if (entry.cid === cid) this.entries.delete(key);
  }
  clear() { this.entries.clear(); }
}

// A check on the active collection alone cannot detect a revoked sibling.
// Compare the normalized grants in memory. Only an opaque marker leaves the probe.
function grants(auth: Authorization) {
  return JSON.stringify(auth.privileges.map(({resource, actions}) =>
    JSON.stringify([resource, [...actions].sort()])).sort());
}

export class PermissionProbe extends DetectionCache<ProbeResult> {
  detect(client: MongoClient, key: ProbeKey, force = false) {
    return this.get(key, force, async old => {
      const previous_at = old?.status === "confirmed" ? old.detected_at : old?.previous_at;
      try {
        const result = await client.db("admin").command(
          { connectionStatus: 1, showPrivileges: true }, { timeoutMS: 5000 },
        );
        const authorization = parseAuthorization(result);
        if (authorization) {
          const same = old?.status === "confirmed" && grants(old.authorization) === grants(authorization);
          const resource_revision = (same && old.resource_revision) || randomUUID();
          return { status: "confirmed", detected_at: Date.now(), authorization, resource_revision };
        }
        return { status: "unknown", detected_at: Date.now(), previous_at,
          reason: "未取得完整的认证和授权信息，当前权限未确认。" };
      } catch (error) {
        const denied = record(error) && Number(error.code) === 13;
        return { status: denied ? "unknown" : "failed", detected_at: Date.now(), previous_at,
          reason: denied ? "当前连接无法读取授权信息，权限未确认。" : "权限检测失败，请重新检测。" };
      }
    });
  }
}
