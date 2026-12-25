import type { Document } from 'mongodb';
import { review, type Destination } from '../shared/confirmation.js';
import { stable } from './serialization.js';
import { AppError } from './errors.js';

// A role's display name conveys no authority. Compare MongoDB's resolved actions
// on their actual resources, including actions inherited through custom roles.
const management = new Set([
  'anyAction', 'createUser', 'dropUser', 'changePassword', 'changeCustomData',
  'setAuthenticationRestriction', 'createRole', 'dropRole', 'grantRole', 'revokeRole',
  'invalidateUserCache', 'dropDatabase', 'collMod', 'convertToCapped', 'compact',
  'enableProfiler', 'reIndex', 'bypassDocumentValidation', 'setUserWriteBlockMode',
  'setParameter', 'setClusterParameter', 'setFeatureCompatibilityVersion',
  'replSetConfigure', 'replSetStateChange', 'shutdown', 'killop', 'killAnySession',
  'addShard', 'removeShard', 'enableSharding', 'moveChunk', 'moveCollection',
  'movePrimary', 'reshardCollection', 'unshardCollection', 'splitChunk',
  'splitVector', 'addShardToZone', 'removeShardFromZone', 'updateZoneKeyRange',
  'configureCollectionBalancing', 'changeStreamPreAndPostImages', 'applyOps',
  'setDefaultRWConcern', 'manageSearchIndex', 'rotateCertificates', 'setAuditConfig',
]);
const diagnostics = new Set(['serverStatus','listDatabases','replSetGetStatus','replSetGetConfig',
  'inprog','top','getLog','getParameter','getClusterParameter','hostInfo','listShards',
  'connPoolStats','getCmdLineOpts','getDefaultRWConcern','getShardMap','getAuditConfig',
  'viewRole','viewUser','find','dbStats','collStats','indexStats','listIndexes','listCollections']);
export function completePrivileges(privileges: unknown): Document[] {
  if (!Array.isArray(privileges) || privileges.some(p => !p?.resource || typeof p.resource !== 'object' ||
    !Array.isArray(p.actions) || p.actions.some((a: unknown) => typeof a !== 'string' || !a)))
    throw new AppError(409, 'INCOMPLETE_PRIVILEGES', '未取得完整权限，请重新加载后核对。');
  return privileges;
}
function covers(have: Document, want: Document) {
  if (have.anyResource === true || stable(have) === stable(want)) return true;
  return typeof have.db === 'string' && typeof want.db === 'string' &&
    typeof have.collection === 'string' && typeof want.collection === 'string' &&
    (!have.db || have.db === want.db) && (!have.collection || have.collection === want.collection);
}
export function expandsManagement(before: Document[], after: Document[]) {
  return completePrivileges(after).some(({resource,actions}) => actions.some((action: string) =>
    (management.has(action) || ((resource.cluster || resource.anyResource) && !diagnostics.has(action))) &&
    !completePrivileges(before).some(p => covers(p.resource,resource) &&
      (p.actions.includes('anyAction') || p.actions.includes(action)))));
}

export function groupReview(c: Destination, id: string, plan: Document) {
  const operation = ['group',id,plan.action];
  switch (plan.action) {
    case 'create_user': return review(c, operation, '创建账号', ['用户名',plan.items[0].user]);
    case 'delete': return review(c, operation, '删除角色', ['角色名称',plan.group.role], { danger:true });
    case 'members': {
      const elevated = plan.items.some((item: Document) => item.elevated);
      const label = !plan.add.length ? '确认移出' : !plan.remove.length ? '确认加入' : '确认调整归属';
      return review(c, operation, label, !elevated ? 'click' :
        plan.items.length === 1 ? ['用户名',plan.items[0].user] : ['连接名称',c.name]);
    }
    case 'update': return review(c, operation, '保存本地说明', 'direct');
    case 'create':
      return review(c, operation, '确认创建分组', expandsManagement([], plan.effective_privileges)
        ? ['角色名称',plan.group.role] : 'click');
    default: throw new AppError(409, 'PLAN_EXPIRED', '请重新生成分组预览。');
  }
}
