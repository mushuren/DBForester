import { featureDecisions, summarize, type Decision, type Feature, type PermissionContext, type PermissionReport, type ResourceRef } from '../../../shared/permissions';
import type { Connection } from '../types';
import { connectionPath } from '../api/api';

export interface PermissionTarget extends ResourceRef { node?:string; related?: ResourceRef[] }

export function permissionPath(id:string, { database, collection, node, related }:PermissionTarget) {
  const query = new URLSearchParams();
  if (database) query.set('database', database);
  if (collection) query.set('collection', collection);
  if (node) query.set('node', node);
  const distinct = new Set<string>();
  for (const target of related ?? []) {
    if (!target.database || (target.database === database && target.collection === collection)) continue;
    distinct.add(JSON.stringify([target.database, target.collection]));
  }
  if (distinct.size) {
    const targets = '[' + [...distinct].sort().join(',') + ']';
    // Never send a command body. Unresolved targets stay unconfirmed.
    if (distinct.size <= 64 && encodeURIComponent(targets).length <= 6500) query.set('targets', targets);
  }
  return connectionPath(id) + '/permissions' + (query.size ? '?' + query : '');
}

export function permissionModel(connection: Connection | undefined, target: PermissionTarget,
  data:PermissionReport|undefined, pending:boolean, error:string) {
  const current = data && connection && data.connection_id === connection.id &&
    data.runtime_revision === (connection.runtime_revision ?? connection.updated_at) &&
    data.node === (target.node ?? '') && data.database === target.database && data.collection === target.collection;
  const report = current && !pending && !error ? data : undefined;
  const failure = error || (!pending && data && !current ? '连接已变化，请刷新连接。' : '');
  const context: PermissionContext = report ?? {
    database:target.database, collection:target.collection, checks:[],
    role:connection?.role ?? 'reader', read_only:!!connection?.read_only,
    status:failure?'failed':'checking', reason:failure || undefined,
  };
  return {
    report, context, operations:report?.operations ?? featureDecisions(context),
    previousAt:report?.previous_at ?? (failure && current ? data.detected_at : undefined),
  };
}

export const operationLabels:Record<Feature,string> = {
  find:'查询文档', insert:'插入文档', update:'更新文档', remove:'删除文档',
  listCollections:'查看完整集合列表', dbStats:'数据库统计', collStats:'集合统计',
  create:'创建集合', collMod:'修改集合配置', drop:'删除集合', rename:'同库重命名', dropDatabase:'删除数据库',
  listIndexes:'查看索引', createIndex:'创建索引', dropIndex:'删除索引', indexStats:'索引统计', validate:'验证集合',
  viewUser:'查看用户', viewRole:'查看角色', createUser:'创建用户', dropUser:'删除用户',
  createRole:'创建角色', dropRole:'删除角色', grantRole:'授予角色', revokeRole:'撤销角色',
  serverStatus:'运行指标', replSetGetStatus:'副本集状态', listShards:'分片列表',
  transaction:'创建事务', session:'创建会话', changeStream:'变更订阅', tasks:'查看工具任务',
};
export const accessGroups: {label:string; keys:Feature[]}[] = [
  {label:'文档查询',keys:['find']},
  {label:'文档写入',keys:['insert','update','remove']},
  {label:'索引管理',keys:['listIndexes','createIndex','dropIndex','indexStats','validate']},
  {label:'集合管理',keys:['listCollections','dbStats','collStats','create','collMod','rename','drop','dropDatabase']},
  {label:'用户与角色',keys:['viewUser','viewRole','createUser','dropUser','createRole','dropRole','grantRole','revokeRole']},
  {label:'实例监控',keys:['serverStatus','replSetGetStatus','listShards']},
  {label:'会话与订阅',keys:['session','transaction','changeStream']},
  {label:'工具任务',keys:['tasks']},
];
export function accessSummary(ctx:PermissionContext, decisions:Record<Feature,Decision>): Decision {
  if (ctx.status !== 'confirmed') return {state:ctx.status,reason:ctx.reason};
  // An inapplicable topology must not make a fully authorized standalone look underprivileged.
  return summarize(Object.values(decisions).filter(item=>item.state!=='unsupported' && item.required?.length));
}
export const topologyLabel = (name?:string) =>
  name==='sharded'?'分片集群':name==='replica_set'?'副本集':name==='standalone'?'单机实例':'—';
