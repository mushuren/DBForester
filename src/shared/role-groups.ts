import type { JsonObject, RoleRef } from './contracts.js';

export const groupPlanVersion = 4;
export const roleKey = ({ db, role }: RoleRef) => JSON.stringify([db, role]);
export const roleRef = ({ db, role }: RoleRef): RoleRef => ({ db, role });
export const sameRole = (a: RoleRef, b: RoleRef) => a.db === b.db && a.role === b.role;

export interface RoleDescription {
  display_name: string;
  description: string;
  revision: number;
}

export interface GroupTarget { database: string; user: string }
export interface RoleGroup extends RoleRef, RoleDescription {
  roles: RoleRef[];
  inherited_roles: RoleRef[];
  privileges: JsonObject[];
  effective_privileges: JsonObject[];
  permissions_complete: boolean;
  members: GroupTarget[];
  member_count: number | null;
  references: RoleRef[];
  references_complete: boolean;
}

const read = new Set([
  'find', 'changeStream', 'collStats', 'dbStats', 'dbHash', 'indexStats', 'listCollections',
  'listIndexes', 'listSearchIndexes', 'listDatabases', 'killCursors', 'planCacheRead', 'viewUser', 'viewRole',
  'serverStatus', 'replSetGetStatus', 'replSetGetConfig', 'inprog', 'getLog', 'getParameter',
  'listShards', 'listSessions', 'getClusterParameter', 'getCmdLineOpts', 'hostInfo', 'top',
]);
const data = new Set(['insert', 'update', 'remove', 'bypassDocumentValidation']);
const structure = new Set([
  'createCollection', 'dropCollection', 'dropDatabase', 'renameCollectionSameDB', 'convertToCapped',
  'collMod', 'createIndex', 'dropIndex', 'reIndex', 'createSearchIndexes', 'dropSearchIndex',
  'updateSearchIndex', 'compact', 'planCacheWrite', 'enableProfiler', 'storageDetails', 'cleanupStructuredEncryptionData', 'compactStructuredEncryptionData',
  'configureQueryAnalyzer', 'analyze',
]);
const users = new Set([
  'createUser', 'dropUser', 'changePassword', 'changeCustomData', 'changeOwnPassword', 'changeOwnCustomData',
  'createRole', 'dropRole', 'grantRole', 'revokeRole', 'setAuthenticationRestriction', 'invalidateUserCache',
]);

const cluster = new Set([
  'addShard', 'removeShard', 'enableSharding', 'shardCollection', 'refineCollectionShardKey',
  'moveChunk', 'moveCollection', 'splitChunk', 'mergeChunks', 'flushRouterConfig', 'replSetConfigure',
  'replSetStateChange', 'resync', 'setParameter', 'setClusterParameter', 'shutdown', 'killop',
  'killAnySession', 'dropConnections', 'rotateCertificates', 'logRotate', 'fsync', 'unlock',
]);

// Labels describe capabilities only. Authorizations always use the original privileges.
export function roleCategories(group: Pick<RoleGroup, 'permissions_complete' | 'effective_privileges'>) {
  if (!group.permissions_complete) return ['权限信息不足'];
  const labels = new Set<string>();
  let readable = false, unknown = false;
  for (const { resource, actions } of group.effective_privileges) {
    if (!Array.isArray(actions) || !actions.length || !resource || typeof resource !== 'object') return ['权限信息不足'];
    for (const action of actions) {
      if (typeof action !== 'string' || !action) return ['权限信息不足'];
      if (action === 'anyAction') labels.add('全部操作');
      else if (users.has(action)) labels.add('用户管理');
      else if (data.has(action)) labels.add('数据写入');
      else if (structure.has(action)) labels.add('结构管理');
      else if (read.has(action)) readable = true;
      else if (cluster.has(action)) labels.add('集群管理');
      else unknown = true;
    }
  }
  if (unknown) labels.add('权限信息不足');
  return labels.size ? [...labels] : [readable ? '只读' : '无授权'];
}
