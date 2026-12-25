// Common MongoDB 8.0 actions. Unlisted actions remain editable in native JSON.
// https://www.mongodb.com/docs/v8.0/reference/privilege-actions/
export const privilegeActions = [
  ['find', '读取文档', '数据读写', 'data'], ['insert', '插入文档', '数据读写', 'data'],
  ['update', '更新文档', '数据读写', 'data'], ['remove', '删除文档', '数据读写', 'data'],
  ['bypassDocumentValidation', '绕过文档验证', '数据读写', 'data'],
  ['listCollections', '列出集合', '数据库与索引', 'database'], ['listIndexes', '查看索引', '数据库与索引', 'data'],
  ['createCollection', '创建集合', '数据库与索引', 'database'], ['dropCollection', '删除集合', '数据库与索引', 'data'],
  ['createIndex', '创建索引', '数据库与索引', 'data'], ['dropIndex', '删除索引', '数据库与索引', 'data'],
  ['collMod', '修改集合选项', '数据库与索引', 'data'], ['collStats', '查看集合统计', '数据库与索引', 'data'],
  ['dbStats', '查看数据库统计', '数据库与索引', 'database'], ['dropDatabase', '删除数据库', '数据库与索引', 'database'],
  ['createUser', '创建用户', '账号与角色', 'database'], ['dropUser', '删除用户', '账号与角色', 'database'],
  ['viewUser', '查看用户', '账号与角色', 'database'], ['changePassword', '修改用户密码', '账号与角色', 'database'],
  ['changeCustomData', '修改用户资料', '账号与角色', 'database'], ['createRole', '创建角色', '账号与角色', 'database'],
  ['dropRole', '删除角色', '账号与角色', 'database'], ['viewRole', '查看角色', '账号与角色', 'database'],
  ['grantRole', '授予角色或权限', '账号与角色', 'database'], ['revokeRole', '撤销角色或权限', '账号与角色', 'database'],
  ['serverStatus', '查看服务器状态', '集群与诊断', 'cluster'], ['replSetGetStatus', '查看副本集状态', '集群与诊断', 'cluster'],
  ['listDatabases', '列出数据库', '集群与诊断', 'cluster'], ['getLog', '读取服务器日志', '集群与诊断', 'cluster'],
  ['getParameter', '读取运行参数', '集群与诊断', 'cluster'], ['setParameter', '修改运行参数', '集群与诊断', 'cluster'],
  ['inprog', '查看当前操作', '集群与诊断', 'cluster'], ['killop', '终止运行中的操作', '集群与诊断', 'cluster'],
] as const;
export type ResourceKind = 'database' | 'collection' | 'all' | 'matching' | 'cluster' | 'advanced';
export function resourceKind(resource: Record<string, unknown>): ResourceKind {
  const keys = Object.keys(resource).sort().join(',');
  if (keys === 'cluster' && resource.cluster === true) return 'cluster';
  if (keys !== 'collection,db' || resource.db !== null && typeof resource.db !== 'string' || resource.collection !== null && typeof resource.collection !== 'string') return 'advanced';
  return resource.db !== '' ? resource.collection !== '' ? 'collection' : 'database' : resource.collection !== '' ? 'matching' : 'all';
}
export function makeResource(kind: ResourceKind, database: string, collection = ''): Record<string, unknown> {
  if (kind === 'cluster') return { cluster: true };
  return { db: kind === 'all' || kind === 'matching' ? '' : database || null, collection: kind === 'collection' || kind === 'matching' ? collection || null : '' };
}
export function actionLabel(action: string) {
  const info = privilegeActions.find(row => row[0] === action);
  return info ? `${info[1]}（${action}）` : action;
}
export function allowedActionOptions(kind: ResourceKind, selected: string[]) {
  const offered = privilegeActions.filter(row => kind === 'cluster' ? row[3] === 'cluster' : row[3] !== 'cluster' && (!(kind === 'collection' || kind === 'matching') || row[3] === 'data'));
  const values = new Set<string>(offered.map(row => row[0]));
  const groups = [...new Set(offered.map(row => row[2]))].map(group => ({ label: group as string, options: offered.filter(row => row[2] === group).map(row => ({ value: row[0] as string, label: actionLabel(row[0]) })) }));
  const extra = selected.filter(action => !values.has(action));
  if (extra.length) groups.push({ label: '已有原生动作（请核对适用范围）', options: extra.map(value => ({ value, label: actionLabel(value) })) });
  return groups;
}
