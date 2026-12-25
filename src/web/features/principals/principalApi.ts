import type { GroupTarget } from '../../../shared/role-groups';
import { post, connectionPath, ApiError } from '../../shared/api/api';
import { principalRows, type PrincipalIdentity, type PrincipalKind, type PrincipalRecord } from './principalModel';
import { resultOutcome } from '../../shared/api/json';
import type { Execution, JsonObject } from '../../shared/types';

export async function principalRead(connectionId: string, database: string, command: JsonObject, signal?: AbortSignal) {
  const response = await post<Execution>(connectionPath(connectionId) + '/execute', { database, command, mode: 'operation' }, signal);
  if (['failed', 'partial', 'unknown', 'pending'].includes(resultOutcome(response) || '')) throw new Error('读取未完成，请刷新后重试。');
  return response.result ?? response;
}
export interface PrincipalQuery { kind: PrincipalKind; database: string; allUsers?: boolean }
export async function readPrincipalList(connectionId: string, query: PrincipalQuery, signal?: AbortSignal): Promise<PrincipalRecord[]> {
  const command = query.kind === 'users'
    ? { usersInfo: query.allUsers ? { forAllDBs: true } : 1, showCredentials: false, showCustomData: true }
    : { rolesInfo: 1, showBuiltinRoles: true };
  const result = await principalRead(connectionId, query.allUsers ? 'admin' : query.database, command, signal);
  return principalRows(result, query.kind);
}

// A restored draft needs current direct grants, even when listing all users is forbidden.
export async function readMemberRoles(connectionId: string, targets: GroupTarget[] | undefined, signal: AbortSignal) {
  if (targets && !targets.length) return [];
  const usersInfo = targets?.map(({ database, user }) => ({ db: database, user })) ?? { forAllDBs: true };
  const result = await principalRead(connectionId, targets?.[0]?.database ?? 'admin',
    { usersInfo, showCredentials: false, showCustomData: false }, signal);
  let rows: PrincipalRecord[];
  try { rows = principalRows(result, 'users'); }
  catch { throw new Error('未取得完整的账号授权信息，请重新加载。'); }
  if (targets && rows.length !== targets.length) throw new Error('所选账号已变化，请刷新后重新选择。');
  return rows;
}

export async function readPrincipal(target: PrincipalIdentity, signal?: AbortSignal): Promise<PrincipalRecord | undefined> {
  const command = target.kind === 'users'
    ? { usersInfo: { user: target.name, db: target.database }, showCredentials: false, showPrivileges: true, showAuthenticationRestrictions: true }
    : { rolesInfo: { role: target.name, db: target.database }, showPrivileges: true, showAuthenticationRestrictions: true };
  const rows = principalRows(await principalRead(target.connectionId, target.database, command, signal), target.kind);
  return rows.find(row => row.db === target.database && row[target.kind === 'users' ? 'user' : 'role'] === target.name);
}
export function principalError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 413) return '结果超过单次读取上限，请缩小数据库范围后重新加载。';
    if (error.status === 403) return '当前连接没有完成此操作所需的权限，请检查平台授权和 MongoDB 账号权限。';
    if (error.status === 401) return '登录已失效，请重新登录。';
  }
  return error instanceof Error ? error.message : '操作未完成，请重新检查目标。';
}
