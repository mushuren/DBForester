import { createHash } from "node:crypto";
import type { Document, MongoClient } from "mongodb";
import type { RoleRef } from "../shared/contracts.js";
import { roleKey, roleRef, type GroupTarget, type RoleDescription, type RoleGroup } from "../shared/role-groups.js";
import { AppError, classify } from "./errors.js";
import { encode, stable } from "./serialization.js";

export const digest = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex");
export type RoleDocument = RoleRef & Document;
export interface RoleLinks {
  members: GroupTarget[];
  member_count: number | null;
  references: RoleRef[];
  references_complete: boolean;
}

export function refs(items: unknown, db = "admin"): RoleRef[] {
  if (!Array.isArray(items)) throw new AppError(422, "ROLE_REF", "角色列表必须是数组。");
  const unique = new Map<string, RoleRef>();
  for (const item of items) {
    const ref = typeof item === "string" ? { db, role: item } : item;
    if (!ref || ![ref.db, ref.role].every(value => typeof value === "string" && value.trim() && !value.includes("\0")))
      throw new AppError(422, "ROLE_REF", "角色必须包含所属库和名称。");
    unique.set(roleKey(ref), roleRef(ref));
  }
  return [...unique.values()].sort((a, b) => a.db.localeCompare(b.db) || a.role.localeCompare(b.role));
}

export function roleSignature(row: RoleDocument) {
  return digest({
    ...roleRef(row), roles: refs(row.roles, row.db), privileges: row.privileges,
    inheritedRoles: refs(row.inheritedRoles ?? [], row.db), inheritedPrivileges: row.inheritedPrivileges,
    authenticationRestrictions: row.authenticationRestrictions ?? [],
    inheritedAuthenticationRestrictions: row.inheritedAuthenticationRestrictions ?? [],
  });
}

export const emptyDescription = { display_name: "", description: "", revision: 0 };

export function snapshot(row: RoleDocument, note: RoleDescription = emptyDescription) {
  return {
    ...roleRef(row), ...note, signature: roleSignature(row), roles: refs(row.roles, row.db),
    inherited_roles: refs(row.inheritedRoles ?? [], row.db),
    permissions_complete: Array.isArray(row.privileges) && Array.isArray(row.inheritedPrivileges),
    privileges: encode(row.privileges ?? []), effective_privileges: encode(row.inheritedPrivileges ?? []),
  };
}

const incomplete = () => new AppError(503, "GROUP_INVENTORY", "未取得完整的角色或成员信息，请重新核对。");

export async function roleRows(client: MongoClient, db: string, target: 1 | RoleRef[] = 1): Promise<RoleDocument[]> {
  const { roles } = await client.db(db).command({
    rolesInfo: target, showBuiltinRoles: false, showPrivileges: true, showAuthenticationRestrictions: true,
  });
  if (!Array.isArray(roles) || roles.some(row => !row || typeof row.db !== "string" || !row.db ||
      typeof row.role !== "string" || !row.role || !Array.isArray(row.roles) || (target === 1 && row.db !== db)) ||
      new Set(roles.map(roleKey)).size !== roles.length) throw incomplete();
  return target === 1 ? roles.filter(row => !row.isBuiltin) : roles;
}

export async function findRole(client: MongoClient, target: RoleRef) {
  const rows = await roleRows(client, target.db, [roleRef(target)]);
  if (rows.some(row => roleKey(row) !== roleKey(target))) throw incomplete();
  return rows[0] as RoleDocument | undefined;
}

async function visibleRows<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (classify(error).status === 403) return undefined;
    throw error;
  }
}

function append<T>(map: Map<string, T[]>, key: string, item: T) {
  const bucket = map.get(key);
  if (bucket) bucket.push(item);
  else map.set(key, [item]);
}

// Users can authenticate against any database. Only roles in the same database
// or in admin may inherit one of the selected database's roles.
export async function roleLinks(client: MongoClient, db: string, roles: RoleDocument[]) {
  const users = await visibleRows(async () => {
    const result = await client.db("admin").command({
      usersInfo: { forAllDBs: true }, showCredentials: false, showCustomData: false,
    });
    if (!Array.isArray(result.users) || result.users.some((u: Document) =>
      !u || typeof u.db !== "string" || !u.db || typeof u.user !== "string" || !u.user || !Array.isArray(u.roles)))
      throw incomplete();
    return result.users as Document[];
  });
  const parents = db === "admin" ? [] : await visibleRows(() => roleRows(client, "admin"));
  const members = new Map<string, GroupTarget[]>(), references = new Map<string, RoleRef[]>();
  for (const u of users ?? []) {
    const member = { database: u.db, user: u.user };
    for (const ref of refs(u.roles, u.db)) if (ref.db === db) append(members, roleKey(ref), member);
  }
  for (const parent of [...roles, ...(parents ?? [])]) {
    for (const ref of refs(parent.roles, parent.db)) if (ref.db === db) append(references, roleKey(ref), roleRef(parent));
  }
  // dropAllRolesFromDatabase also removes grants of built-in roles from this database.
  // Inspect every grant, including when the custom role list itself is empty.
  return (target: RoleRef | "all"): RoleLinks => {
    const direct = target === "all"
      ? [...new Set([...members.values()].flat())]
      : members.get(roleKey(target)) ?? [];
    return {
      members: direct.sort((a, b) => a.database.localeCompare(b.database) || a.user.localeCompare(b.user)),
      member_count: users ? direct.length : null,
      references: refs(target === "all" ? [...references.values()].flat() : references.get(roleKey(target)) ?? []),
      references_complete: parents !== undefined,
    };
  };
}

export function assertEmpty(links: RoleLinks, bulk = false) {
  if (links.member_count === null || !links.references_complete)
    throw new AppError(409, "GROUP_INVENTORY", "无法核对全部成员和角色引用，请检查用户与角色查看权限。");
  if (links.members.length || links.references.length) {
    const targets = [
      ...links.members.map(u => u.database + " / " + u.user),
      ...links.references.map(r => r.db + " / " + r.role),
    ];
    const hint = bulk ? "批量删除会影响本库的内置角色授权，请改为逐个删除未被引用的自定义角色。" : "请先移出成员或解除角色引用。";
    throw new AppError(409, "GROUP_REFERENCED", "角色仍被引用：" + targets.slice(0, 10).join("、") +
      (targets.length > 10 ? "…" : "") + "。" + hint, "failed", links);
  }
}

export async function listRoleGroups(client: MongoClient, db: string, note: (ref: RoleRef) => RoleDescription): Promise<RoleGroup[]> {
  const roles = await roleRows(client, db);
  if (!roles.length) return [];
  const links = await roleLinks(client, db, roles);
  return roles.map(row => {
    const { signature, ...group } = snapshot(row, note(row));
    return { ...group, ...links(row) };
  }).sort((a, b) => a.role.localeCompare(b.role));
}
