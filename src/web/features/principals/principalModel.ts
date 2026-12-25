import { parseJson } from '../../shared/api/json.ts';
import { roleKey } from '../../../shared/role-groups.ts';
import type { RoleRef } from '../../../shared/contracts';
import type { GroupChangePlan } from './principalGroups';

export type PrincipalKind = 'users' | 'roles';
export interface PrincipalIdentity { connectionId: string; kind: PrincipalKind; database: string; name: string }
export { roleKey };
export type { RoleRef } from '../../../shared/contracts';
export type PrincipalRecord = Record<string, unknown> & { db: string; user?: string; role?: string; roles: RoleRef[]; isBuiltin?: boolean };
export function principalKey(target: PrincipalIdentity) {
  return JSON.stringify([target.connectionId, target.kind, target.database, target.name]);
}
export function identityOf(connectionId: string, kind: PrincipalKind, row: PrincipalRecord): PrincipalIdentity {
  return { connectionId, kind, database: row.db, name: String(kind === 'users' ? row.user : row.role) };
}
export function roleLabel(role: RoleRef) { return `${role.db} / ${role.role}`; }
export function roleRefs(value: unknown): RoleRef[] {
  if (!Array.isArray(value)) throw new Error('角色列表必须是数组。');
  const found = new Map<string, RoleRef>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof item.db !== 'string' || !item.db.trim() || typeof item.role !== 'string' || !item.role.trim()) {
      throw new Error('每个角色都需要角色所属库和角色名。');
    }
    const row = { db: item.db, role: item.role }; found.set(roleKey(row), row);
  }
  return [...found.values()];
}
export function parseRoles(text: string) { return roleRefs(parseJson(text, '角色列表')); }
export function principalRows(value: unknown, kind: PrincipalKind): PrincipalRecord[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as Record<string, unknown>)[kind])) {
    throw new Error('服务器未返回完整列表，请刷新后重试。');
  }
  return ((value as Record<string, unknown>)[kind] as unknown[]).map(item => {
    if (!item || typeof item !== 'object') throw new Error('账号或角色信息不完整。');
    const row = item as PrincipalRecord;
    if (typeof row.db !== 'string' || typeof row[kind === 'users' ? 'user' : 'role'] !== 'string') throw new Error('账号或角色缺少完整身份。');
    return { ...row, roles: roleRefs(row.roles) };
  });
}

export type PrincipalAction = 'create' | 'attributes' | 'grant' | 'revoke' | 'replace_roles' | 'reset_password' | 'delete' | 'privileges';
export interface PrincipalDraft {
  target: PrincipalIdentity; action: PrincipalAction; roles: RoleRef[]; password: string;
  authentication: 'password' | 'external'; privileges: string; extra: string; note?: string; groups?: RoleRef[];
}
export interface PrincipalChange { label: string; before: unknown; after: unknown }
export interface PrincipalPlan {
  target: PrincipalIdentity; action: PrincipalAction; command: Record<string, unknown>;
  before?: PrincipalRecord; changes: PrincipalChange[]; noChange: boolean; groupPlan?: GroupChangePlan;
}
export const actionLabels: Record<PrincipalAction, string> = {
  create: '创建', attributes: '编辑属性', grant: '追加角色', revoke: '撤销角色', replace_roles: '替换全部角色',
  reset_password: '重置密码', delete: '删除', privileges: '编辑直接权限',
};
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value) ?? 'undefined';
}
export function sameRoles(a: unknown, b: unknown) {
  return canonical(roleRefs(a).map(roleKey).sort()) === canonical(roleRefs(b).map(roleKey).sort());
}
export function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function principalField(row: PrincipalRecord | undefined, key: string, kind: PrincipalKind): unknown {
  const value = row?.[key];
  // rolesInfo wraps the role's own restriction set once; updateRole expects
  // the inner array. Never combine inherited restriction sets with this one.
  return key === 'authenticationRestrictions' && kind === 'roles' && Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) ? value[0] : value;
}
export function advancedValues(row: PrincipalRecord | undefined, kind: PrincipalKind) {
  const fields = kind === 'users' ? ['customData', 'mechanisms', 'authenticationRestrictions'] : ['authenticationRestrictions'];
  return Object.fromEntries(fields.filter(key => row?.[key] !== undefined).map(key => [key, principalField(row, key, kind)]));
}
export function newPrincipalDraft(target: PrincipalIdentity, action: PrincipalAction, before?: PrincipalRecord): PrincipalDraft {
  return { target, action, password: '', authentication: target.database === '$external' ? 'external' : 'password',
    roles: action === 'replace_roles' ? [...(before?.roles ?? [])] : [], groups: [],
    privileges: JSON.stringify(before?.privileges ?? [], null, 2),
    extra: JSON.stringify(action === 'attributes' || action === 'privileges' ? advancedValues(before, target.kind) : {}, null, 2),
    note: typeof objectValue(before?.customData).description === 'string' ? String(objectValue(before?.customData).description) : '',
  };
}
export function validatePrivileges(value: unknown, database: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('直接权限必须是数组。');
  return value.map(item => {
    const row = objectValue(item), resource = objectValue(row.resource);
    if (resource.db === null || resource.collection === null) throw new Error('请填写资源范围中的数据库或集合名称，不能用空值代替指定目标。');
    if (!Object.keys(resource).length || !Array.isArray(row.actions) || !row.actions.length || row.actions.some(a => typeof a !== 'string' || !a.trim())) throw new Error('每条权限都需要资源范围和至少一个允许操作。');
    if (database !== 'admin' && (resource.db !== database || typeof resource.collection !== 'string' || 'cluster' in resource || 'anyResource' in resource)) throw new Error('跨数据库、集群或全部资源权限需要在 admin 数据库中定义角色。');
    return { ...row, resource, actions: [...new Set(row.actions)] };
  });
}
function samePrivileges(a: unknown, b: unknown) {
  // MongoDB combines entries for the same resource and may reorder actions.
  // Compare that meaning without rewriting the user's native definition.
  const normalize = (value: unknown) => {
    if (!Array.isArray(value)) return value;
    const resources = new Map<string, Set<string>>();
    for (const item of value) {
      const { actions, ...definition } = objectValue(item);
      if (!Array.isArray(actions) || actions.some(action => typeof action !== 'string')) return value;
      const key = canonical(definition), merged = resources.get(key) ?? new Set<string>();
      for (const action of actions) merged.add(action);
      resources.set(key, merged);
    }
    return [...resources].map(([resource, actions]) => canonical([resource, [...actions].sort()])).sort();
  };
  return canonical(normalize(a)) === canonical(normalize(b));
}
function extraFields(draft: PrincipalDraft, before?: PrincipalRecord) {
  const value = parseJson(draft.extra, '高级参数');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('高级参数必须是对象。');
  const allowed = new Set(['authenticationRestrictions', 'writeConcern', 'comment', ...(draft.target.kind === 'users' ? ['customData', 'mechanisms', ...(draft.action === 'create' ? ['digestPassword'] : [])] : [])]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`高级参数不能包含 ${key}，请使用对应操作或表单字段。`);
  if ('customData' in value && (!value.customData || typeof value.customData !== 'object' || Array.isArray(value.customData))) throw new Error('自定义资料 customData 必须是对象。');
  if ('mechanisms' in value && (!Array.isArray(value.mechanisms) || value.mechanisms.some(v => typeof v !== 'string'))) throw new Error('认证方式 mechanisms 必须是字符串数组。');
  if ('authenticationRestrictions' in value && (!Array.isArray(value.authenticationRestrictions) || value.authenticationRestrictions.some(item => !item || typeof item !== 'object' || Array.isArray(item)))) throw new Error('认证限制 authenticationRestrictions 必须是限制对象组成的一层数组。');
  const previousNote = objectValue(before?.customData).description;
  if (draft.target.kind === 'users' && draft.note !== undefined && draft.note !== (typeof previousNote === 'string' ? previousNote : '')) {
    const data = { ...objectValue(value.customData ?? before?.customData) };
    if ('description' in data && canonical(data.description) !== canonical(previousNote) && data.description !== draft.note) throw new Error('备注与高级参数中的 description 不一致，请统一后再预览。');
    if (draft.note) data.description = draft.note; else delete data.description;
    value.customData = data;
  }
  return value;
}
export function buildPrincipalPlan(draft: PrincipalDraft, before?: PrincipalRecord): PrincipalPlan {
  const { target, action } = draft;
  if (!target.database.trim() || !target.name.trim()) throw new Error('请填写目标数据库和名称。');
  if (before && (before.db !== target.database || before[target.kind === 'users' ? 'user' : 'role'] !== target.name)) throw new Error('目标身份已变化，请重新打开详情。');
  if (before?.isBuiltin) throw new Error('内置角色仅供查看和授予，不能修改或删除。');
  if (action === 'create' && before) throw new Error('同名目标已存在，请选择其他名称。');
  if (action !== 'create' && !before && action !== 'delete') throw new Error('目标已不存在，请刷新列表。');
  const suffix = target.kind === 'users' ? 'User' : 'Role';
  let command: Record<string, unknown> = {}, noChange = false;
  const changes: PrincipalChange[] = [];
  if (action === 'delete') {
    command = { ['drop' + suffix]: target.name }; noChange = !before;
    if (target.kind === 'users' && before?.roles.length) changes.push({ label: '直接角色', before: before.roles, after: [] });
    changes.push({ label: target.kind === 'users' ? '账号' : '角色', before: target.name, after: '删除' });
  } else if (action === 'reset_password') {
    if (target.kind !== 'users' || target.database === '$external') throw new Error('此账号的密码由外部身份系统管理。');
    if (!draft.password) throw new Error('请填写新密码。');
    command = { updateUser: target.name, pwd: draft.password };
    changes.push({ label: '密码', before: '保密', after: '设置新密码，保留角色和其他属性' });
  } else if (['grant', 'revoke', 'replace_roles'].includes(action)) {
    const current = before!.roles;
    const selected = roleRefs(draft.roles);
    if (target.kind === 'roles' && selected.some(role => (target.database !== 'admin' && role.db !== target.database) || (role.db === target.database && role.role === target.name))) throw new Error('角色不能继承自身；非 admin 角色只能继承同库角色。');
    const oldKeys = new Set(current.map(roleKey)), selectedKeys = new Set(selected.map(roleKey));
    const delta = selected.filter(role => action === 'grant' ? !oldKeys.has(roleKey(role)) : oldKeys.has(roleKey(role)));
    const after = action === 'grant' ? [...current, ...delta] : action === 'revoke' ? current.filter(role => !selectedKeys.has(roleKey(role))) : selected;
    command = action === 'replace_roles' ? { ['update' + suffix]: target.name, roles: selected } : { [(action === 'grant' ? 'grantRolesTo' : 'revokeRolesFrom') + suffix]: target.name, roles: delta };
    noChange = sameRoles(current, after);
    changes.push({ label: target.kind === 'users' ? '直接角色' : '继承角色', before: current, after });
  } else {
    const extra = extraFields(draft, before);
    command = { [(action === 'create' ? 'create' : 'update') + suffix]: target.name };
    if (action === 'create') {
      const roles = roleRefs(target.kind === 'users' ? [...draft.roles, ...(draft.groups ?? [])] : draft.roles);
      if (target.kind === 'roles' && roles.some(role => target.database !== 'admin' && role.db !== target.database || role.db === target.database && role.role === target.name)) throw new Error('角色不能继承自身；非 admin 角色只能继承同库角色。');
      command.roles = roles; changes.push({ label: target.kind === 'users' ? '初始角色' : '继承角色', before: [], after: roles });
      if (target.kind === 'users') {
        if (draft.authentication === 'external') { if (target.database !== '$external') throw new Error('外部身份账号应创建在 $external 数据库。'); }
        else { if (target.database === '$external') throw new Error('$external 账号不能设置数据库密码。'); if (!draft.password) throw new Error('请填写新账号密码。'); command.pwd = draft.password; }
      }
    }
    if (target.kind === 'roles' && (action === 'create' || action === 'privileges')) {
      command.privileges = validatePrivileges(parseJson(draft.privileges, '直接权限'), target.database);
      if (action === 'create' || !samePrivileges(before?.privileges, command.privileges)) changes.push({ label: '直接权限', before: before?.privileges ?? [], after: command.privileges });
      else delete command.privileges;
    }
    const labels: Record<string, string> = { customData: '自定义资料', mechanisms: '认证方式', authenticationRestrictions: '认证来源限制', digestPassword: '密码摘要方式' };
    for (const [key, value] of Object.entries(extra)) {
      if (['writeConcern', 'comment'].includes(key)) { command[key] = value; continue; }
      const previous = principalField(before, key, target.kind);
      if (canonical(value) !== canonical(previous)) { command[key] = value; changes.push({ label: labels[key] ?? key, before: previous, after: value }); }
    }
    noChange = action !== 'create' && !changes.length;
  }
  return { target: { ...target }, action, command, before, changes, noChange };
}
/** Compare only fields this operation could replace; unrelated changes are preserved. */
export function previewIsCurrent(plan: PrincipalPlan, current?: PrincipalRecord): boolean {
  if (plan.action === 'create') return !current;
  if (!plan.before || !current) return !plan.before && !current;
  if (canonical(plan.before.userId) !== canonical(current.userId)) return false;
  if (['grant', 'revoke', 'reset_password'].includes(plan.action)) return true;
  if (plan.action === 'replace_roles') return sameRoles(plan.before.roles, current.roles);
  const fields = plan.action === 'delete' ? ['roles', 'privileges', 'customData', 'authenticationRestrictions', 'mechanisms'] : Object.keys(plan.command).filter(key => !['updateUser', 'updateRole', 'writeConcern', 'comment'].includes(key));
  return fields.every(key => key === 'roles' ? sameRoles(plan.before![key], current[key]) : key === 'privileges' ? samePrivileges(plan.before![key], current[key]) : canonical(principalField(plan.before, key, plan.target.kind)) === canonical(principalField(current, key, plan.target.kind)));
}
export function resolveExecutionPlan(plan: PrincipalPlan, draft: PrincipalDraft, current?: PrincipalRecord): PrincipalPlan {
  if (!previewIsCurrent(plan, current)) throw new Error('目标状态已变化，请返回修改后重新预览。');
  if (!['grant', 'revoke'].includes(plan.action)) return plan;
  if (plan.noChange && !buildPrincipalPlan(draft, current).noChange) throw new Error('授权状态已变化，请返回修改后重新预览。');
  // Freeze the delta that the user reviewed. A concurrent change must not add
  // newly missing grants or newly present revocations to the confirmed command.
  return buildPrincipalPlan({ ...draft, roles: roleRefs(plan.command.roles) }, current);
}
export function verifyPrincipalPlan(plan: PrincipalPlan, current?: PrincipalRecord): boolean {
  if (plan.action === 'delete') return !current;
  if (!current || plan.action === 'reset_password') return false;
  if (plan.action === 'grant' || plan.action === 'revoke') {
    const found = new Set(current.roles.map(roleKey));
    return roleRefs(plan.command.roles).every(role => found.has(roleKey(role)) === (plan.action === 'grant'));
  }
  return Object.entries(plan.command).filter(([key]) => !['createUser', 'createRole', 'updateUser', 'updateRole', 'pwd', 'digestPassword', 'writeConcern', 'comment'].includes(key)).every(([key, value]) => key === 'roles' ? sameRoles(value, current.roles) : key === 'privileges' ? samePrivileges(value, current.privileges) : canonical(value) === canonical(principalField(current, key, plan.target.kind)));
}
