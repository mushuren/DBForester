import type { Document, MongoClient } from "mongodb";
import type { RoleRef } from "../shared/contracts.js";
import { roleKey, roleRef, sameRole } from "../shared/role-groups.js";
import { AppError } from "./errors.js";
import { completePrivileges } from "./group-risk.js";
import { findRole, refs, roleRows, roleSignature } from "./role-catalog.js";
import { encode } from "./serialization.js";

export function checkRoleName(group: RoleRef) {
  const { db, role } = group;
  if (!db || !role || db !== db.trim() || role !== role.trim() || /[\x00-\x1f\x7f]/.test(role + db) ||
      /[\s.\/$"\\]/.test(db) || db === "local" || Buffer.byteLength(db) > 63 || role.length > 256)
    throw new AppError(422, "ROLE_NAME", "请检查角色所属库和角色名称，不能使用空名称、首尾空格、控制字符或 local 库。");
}

export async function resolveRoles(client: MongoClient, requested: RoleRef[]) {
  if (!requested.length) return [];
  const roles = await roleRows(client, requested[0].db, requested);
  const byKey = new Map(roles.map(row => [roleKey(row), row]));
  return requested.map(ref => {
    const row = byKey.get(roleKey(ref));
    if (!row) throw new AppError(409, "ROLE_CHANGED", "找不到角色 " + ref.db + " / " + ref.role + "，请重新选择。");
    return row;
  });
}

export async function prepareRole(client: MongoClient, group: RoleRef, parents: RoleRef[], privileges: Document[]) {
  checkRoleName(group);
  const roles = refs(parents, group.db);
  if (roles.some(ref => sameRole(ref, group) || (group.db !== "admin" && ref.db !== group.db)))
    throw new AppError(422, "ROLE_INHERITANCE", "角色不能继承自身，非 admin 角色只能继承同库角色。");
  if (!Array.isArray(privileges) || privileges.some(p =>
    !p?.resource || typeof p.resource !== "object" || !Object.keys(p.resource).length ||
    !Array.isArray(p.actions) || !p.actions.length || p.actions.some((a: unknown) => typeof a !== "string" || !a.trim()) ||
    (group.db !== "admin" && (p.resource.db !== group.db || typeof p.resource.collection !== "string" ||
      "cluster" in p.resource || "anyResource" in p.resource))))
    throw new AppError(422, "PRIVILEGES", "请核对直接权限的资源与操作。跨库或集群权限需要在 admin 定义。");
  if (await findRole(client, group))
    throw new AppError(409, "GROUP_DUPLICATE", "该数据库已有同名角色，请选择其他名称。");
  const inherited = await resolveRoles(client, roles);
  return {
    roles,
    privileges: encode(privileges),
    effective_privileges: encode([...privileges, ...inherited.flatMap(r => completePrivileges(r.inheritedPrivileges))]),
    dependencies: inherited.map(r => ({ ...roleRef(r), signature: roleSignature(r) })),
  };
}
