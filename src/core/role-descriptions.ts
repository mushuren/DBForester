import type { RoleRef } from "../shared/contracts.js";
import type { RoleDescription } from "../shared/role-groups.js";
import type { Store } from "./store.js";
import { AppError } from "./errors.js";
import { emptyDescription } from "./role-catalog.js";

export interface DirectoryScope { connection: string; source: string }

export function descriptionFor(store: Store, scope: DirectoryScope, ref: RoleRef): RoleDescription {
  return store.get<RoleDescription>(
    "SELECT display_name,description,revision FROM role_descriptions WHERE connection_id=? AND source_id=? AND db=? AND role=?",
    scope.connection, scope.source, ref.db, ref.role,
  ) ?? emptyDescription;
}

export function describeRole(ref: RoleRef, displayName = "", description = "", revision = 0) {
  if (displayName.trim().length > 100 || description.trim().length > 1000)
    throw new AppError(422, "GROUP_NAME", "显示名称不超过 100 字，说明不超过 1000 字。");
  return { db: ref.db, role: ref.role, display_name: displayName.trim(), description: description.trim(), revision };
}

export function saveDescription(store: Store, scope: DirectoryScope, group: RoleRef & RoleDescription) {
  const params = [scope.connection, scope.source, group.db, group.role];
  const changed = group.revision === 0
    ? store.run(`INSERT INTO role_descriptions(connection_id,source_id,db,role,display_name,description,revision)
        VALUES (?,?,?,?,?,?,1) ON CONFLICT DO NOTHING`, ...params, group.display_name, group.description)
    : store.run(`UPDATE role_descriptions SET display_name=?,description=?,revision=revision+1
        WHERE connection_id=? AND source_id=? AND db=? AND role=? AND revision=?`,
        group.display_name, group.description, ...params, group.revision);
  if (!changed.changes) throw new AppError(409, "GROUP_CHANGED", "本地显示名称或说明已变化，请刷新后重试。");
}

export function forgetDescription(store: Store, scope: DirectoryScope, db: string, role?: string) {
  if (role === undefined)
    store.run("DELETE FROM role_descriptions WHERE connection_id=? AND source_id=? AND db=?", scope.connection, scope.source, db);
  else
    store.run("DELETE FROM role_descriptions WHERE connection_id=? AND source_id=? AND db=? AND role=?", scope.connection, scope.source, db, role);
}
