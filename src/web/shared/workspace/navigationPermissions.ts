import { blocked, decide, type PermissionContext, type PermissionReport } from '../../../shared/permissions';

export function navigationRestriction(page:string, access:Pick<PermissionReport,'operations'> & {context:PermissionContext}) {
  const {context,operations}=access;
  // History, local drafts, help, recovery and alternate targets remain accessible.
  // The group audit log is a platform operation even if MongoDB cannot list users.
  if (page==='principals') return blocked(decide(context,{minimum:'admin'}));
  if (page==='indexes' && context.collection) {
    const options=[operations.listIndexes,operations.createIndex,operations.indexStats,operations.validate];
    if (options.every(item=>blocked(item) && item.state!=='checking'))
      return '当前集合没有可用的索引操作。'+operations.listIndexes.reason;
  }
}
