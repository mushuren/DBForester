import type { Requirement } from '../../../shared/confirmation';
import { roleKey, type GroupTarget, type RoleDescription, type RoleGroup } from '../../../shared/role-groups';
import type { Connection } from '../../shared/types';
import { roleLabel, type PrincipalRecord, type RoleRef } from './principalModel';

export type { GroupTarget };
export type PrincipalGroup = RoleGroup;
type GroupPreview = Omit<PrincipalGroup, 'members' | 'member_count' | 'references' | 'references_complete'>;
export interface GroupJobItem extends Partial<GroupTarget> {
  elevated?: boolean; db?: string; role?: string; name?: string; state?: string; message?: string;
  before?: RoleRef[]; after?: RoleRef[]; grant?: RoleRef[]; revoke?: RoleRef[]; permission_change?: boolean;
  desired?: { roles: RoleRef[] };
  steps?: { name: string; state: string }[];
}
export interface GroupChangePlan {
  requirement: Requirement;
  id: string; action: 'create' | 'update' | 'delete' | 'members' | 'create_user';
  version?: number; local_only?: boolean;
  groups: GroupPreview[];
  group?: RoleRef & RoleDescription;
  items: GroupJobItem[]; add?: RoleRef[]; remove?: RoleRef[];
  roles?: RoleRef[]; privileges?: Record<string, unknown>[]; effective_privileges?: Record<string, unknown>[];
  command?: Record<string, unknown>;
}
export interface GroupJob {
  id: string; state: string; error?: string; items: GroupJobItem[]; plan: Omit<GroupChangePlan, 'requirement'>; created_at: number;
}
export type GroupJobSummary = Pick<GroupJob, 'id' | 'state' | 'created_at'> & { action: GroupChangePlan['action'] };
export const activeGroupJob = (job: Pick<GroupJob, 'state'>) => ['queued', 'running', 'cancelling'].includes(job.state);
export const groupStateLabels: Record<string, string> = {
  loading: '正在读取结果', queued: '等待执行', running: '执行中', cancelling: '正在停止后续操作', cancelled: '已停止',
  verified: '核对一致', failed: '执行失败', not_run: '未执行', partial: '部分完成',
  needs_verification: '待核对', mismatch: '当前状态不一致',
  connection_changed: '连接已变化，原结果未确认',
};

export const groupSelector = roleKey;
export const groupName = (group: RoleRef & { display_name?: string }) => group.display_name || group.role;
export const groupLabel = (group: RoleRef & { display_name?: string }) =>
  group.display_name ? group.display_name + ' · ' + roleLabel(group) : roleLabel(group);

export type GroupIndex = ReadonlyMap<string, PrincipalGroup>;

export const targetKey = ({ database, user }: GroupTarget) => JSON.stringify([database, user]);

// Only the direct grants are needed for the picker. Keep this index out of drafts and requests.
export function indexAccounts(rows: PrincipalRecord[]) {
  const accounts = new Map<string, { target: GroupTarget; roles: Set<string> }>();
  for (const row of rows) {
    if (!row.user) throw new Error('账号缺少完整身份，请刷新后重试。');
    const target = { database: row.db, user: row.user };
    accounts.set(targetKey(target), { target, roles: new Set(row.roles.map(roleKey)) });
  }
  return accounts;
}

export type AccountIndex = ReturnType<typeof indexAccounts>;
export interface MembershipEdit {
  targets: GroupTarget[];
  add: RoleRef[];
  remove: RoleRef[];
  group?: RoleRef;
  fixedTargets?: boolean;
}

export function memberFilter(edit: MembershipEdit) {
  if (!edit.group) return;
  const key = roleKey(edit.group);
  if (edit.add.some(role => roleKey(role) === key)) return { key, joined: false };
  if (edit.remove.some(role => roleKey(role) === key)) return { key, joined: true };
}

export function memberCandidates(accounts: AccountIndex, edit: MembershipEdit) {
  const filter = memberFilter(edit);
  const selected = new Set(edit.targets.map(targetKey));
  const options: GroupTarget[] = [];
  for (const [key, { target, roles }] of accounts) {
    if (selected.has(key)) continue;
    if (filter && roles.has(filter.key) !== filter.joined) continue;
    options.push(target);
  }
  const empty = selected.size ? '已选择全部可用账号' : !accounts.size ? '当前连接暂无账号'
    : filter?.joined ? '该分组暂无直接成员' : '所有账号均已加入该分组';
  return { options, empty };
}

export interface GroupChoices {
  options: { group: PrincipalGroup; count: number }[];
  empty: string;
}

export function membershipChoices(accounts: AccountIndex, edit: MembershipEdit, db: string, groups: GroupIndex) {
  const targets = new Set(edit.targets.map(targetKey));
  const counts = new Map<string, number>();
  for (const key of targets) {
    const account = accounts.get(key);
    if (!account) return undefined;
    for (const role of account.roles) counts.set(role, (counts.get(role) ?? 0) + 1);
  }

  // Account grants cover all databases. Only the visible database has a complete role catalog.
  const selected = new Set([...edit.add, ...edit.remove].map(roleKey));
  const changes = (adding: boolean) => {
    const affected = (key: string) => {
      const members = counts.get(key) ?? 0;
      return adding ? targets.size - members : members;
    };
    const value = (adding ? edit.add : edit.remove).filter(ref => {
      const key = roleKey(ref);
      if (ref.db === db && (!groups.has(key) || adding && !groups.get(key)?.permissions_complete)) return false;
      if (!targets.size) return !!edit.group && key === roleKey(edit.group);
      return affected(key) > 0;
    });
    const options: GroupChoices['options'] = [];
    let incomplete = false, excluded = false;
    for (const [key, group] of groups) {
      const count = affected(key);
      if (!count) continue;
      if (selected.has(key)) { excluded = true; continue; }
      if (adding && !group.permissions_complete) { incomplete = true; continue; }
      options.push({ group, count });
    }
    const empty = !targets.size ? '请先选择账号' : !groups.size ? '本库暂无用途分组'
      : incomplete ? '未取得分组的完整权限，请刷新后重试'
      : value.some(ref => ref.db === db) ? '已选择全部可用分组'
      : excluded ? '本库没有其他可选分组'
      : adding ? '已加入本库全部分组' : '本库没有可移出的分组';
    return { value, options, empty };
  };
  return { add: changes(true), remove: changes(false) };
}

export function linkedGroups(row: Pick<PrincipalRecord, 'roles'>, groups: GroupIndex) {
  return row.roles.flatMap(role => groups.get(roleKey(role)) ?? [])
    .sort((a, b) => a.role.localeCompare(b.role));
}

export function matchesGroupFilter(row: PrincipalRecord, filter: string, groups: GroupIndex) {
  if (filter === 'all') return true;
  if (filter === 'ungrouped') return !row.roles.some(role => groups.has(roleKey(role)));
  return groups.has(filter) && row.roles.some(role => roleKey(role) === filter);
}

export function groupWriteRestriction(connection: Pick<Connection, 'role' | 'read_only'>, loading: boolean, error: string) {
  if (connection.role !== 'admin') return '管理分组需要当前连接的管理员权限。';
  if (connection.read_only) return '当前连接为只读模式，无法修改分组。';
  if (loading) return '正在获取分组信息，请稍候。';
  if (error) return '未能获取完整的分组信息，请刷新后重试。';
  return '';
}

export function groupDeleteRestriction(group: Pick<PrincipalGroup, 'member_count' | 'references' | 'references_complete'>) {
  if (group.member_count === null || !group.references_complete) return '无法核对全部成员和角色引用，请检查用户与角色查看权限。';
  const members = group.member_count, roles = group.references.length;
  if (members && roles) return `该分组还有 ${members} 名成员，并被 ${roles} 个角色引用。请先移出成员并解除引用。`;
  if (members) return `该分组还有 ${members} 名成员，请先移出全部成员再删除。`;
  if (roles) return `该分组仍被 ${roles} 个角色引用，请先解除引用再删除。`;
  return '';
}
