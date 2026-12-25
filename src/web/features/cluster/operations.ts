import { commandRule } from '../../../shared/command-permissions';
import { decide, type PermissionContext } from '../../../shared/permissions';
import type { CommandEntry, JsonObject } from '../../shared/types';

export type Group='replica'|'sharding'|'diagnostics'|'runtime';
export interface Selection {group:Group; label:string; node:string; manual?:boolean}
export type Operation={label:string;command:JsonObject;write?:boolean;database?:string;note?:string};
export const groups:Record<Group,Operation[]>={
 replica:[{label:'副本集状态',command:{replSetGetStatus:1}},{label:'副本集配置',command:{replSetGetConfig:1,commitmentStatus:true}},{label:'初始化副本集',command:{replSetInitiate:{_id:'<副本集名称>',members:[{_id:0,host:'<host:port>'}]}},write:true},{label:'修改副本集配置',command:{replSetReconfig:{_id:'<副本集名称>',version:1,members:[]}},write:true,note:'先读取当前配置，基于最新 version 修改成员。不要用示例配置覆盖现有副本集。'},{label:'主节点降级',command:{replSetStepDown:60},write:true},{label:'选择同步源',command:{replSetSyncFrom:'<host:port>'},write:true},{label:'调整 oplog',command:{replSetResizeOplog:1,size:1024},write:true}],
 sharding:[{label:'分片列表',command:{listShards:1}},{label:'均衡器状态',command:{balancerStatus:1}},{label:'启动均衡器',command:{balancerStart:1},write:true},{label:'停止均衡器',command:{balancerStop:1},write:true},{label:'添加分片',command:{addShard:'<replicaSet/host:port>'},write:true},{label:'移除分片',command:{removeShard:'<分片名称>'},write:true},{label:'分片集合',command:{shardCollection:'<数据库.集合>',key:{'<分片键>':1}},write:true},{label:'重新分片',command:{reshardCollection:'<数据库.集合>',key:{'<分片键>':1}},write:true},{label:'取消分片',command:{unshardCollection:'<数据库.集合>',toShard:'<分片名称>'},write:true},{label:'迁移集合',command:{moveCollection:'<数据库.集合>',toShard:'<分片名称>'},write:true},{label:'配置区域范围',command:{updateZoneKeyRange:'<数据库.集合>',min:{'<分片键>':0},max:{'<分片键>':100},zone:'<区域名称>'},write:true}],
 diagnostics:[{label:'服务器状态',command:{serverStatus:1}},{label:'主机信息',command:{hostInfo:1}},{label:'当前操作',command:{currentOp:1,$all:true}},{label:'终止操作',command:{killOp:1,op:0},write:true},{label:'最近日志',command:{getLog:'global'}},{label:'启动参数',command:{getCmdLineOpts:1}},{label:'数据访问统计',command:{top:1}},{label:'连接池统计',command:{connPoolStats:1}},{label:'Profiler 状态',command:{profile:-1},database:'selected'},{label:'设置 Profiler',command:{profile:1,slowms:100},write:true,database:'selected'}],
 runtime:[{label:'读取运行参数',command:{getParameter:'*'}},{label:'修改运行参数',command:{setParameter:1,'<参数名称>':'<参数值>'},write:true},{label:'读取集群参数',command:{getClusterParameter:'*'}},{label:'修改集群参数',command:{setClusterParameter:{'<参数名称>':{}}},write:true},{label:'读写关注默认值',command:{getDefaultRWConcern:1}},{label:'设置读写关注',command:{setDefaultRWConcern:1,defaultReadConcern:{level:'local'},defaultWriteConcern:{w:'majority'}},write:true},{label:'日志轮转',command:{logRotate:1},write:true}]
};

export function initialOperation(context:PermissionContext, entries:CommandEntry[], database:string, within?:Group) {
  const caps=context.deployment;
  const preferred:Group=caps?.topology==='sharded' ? 'sharding' :
    caps?.topology==='replica_set' && !caps.shard && !caps.directShardRestricted ? 'replica' : 'diagnostics';
  const order:Group[]=within ? [within] : [preferred,'diagnostics','runtime'];
  if(!within && preferred==='diagnostics' && caps?.topology==='replica_set')order.push('replica');
  const group=within??preferred;
  const fallback={group,operation:groups[group][0]};
  if(!caps || !entries.length)return fallback;
  // Match the same per-command checks as the Run button. Do not probe individual commands.
  let unconfirmed:typeof fallback|undefined;
  for(const key of new Set(order)) {
    for(const operation of groups[key]) {
      if(operation.write)continue;
      const db=operation.database==='selected'?database:'admin';
      const rule=commandRule(db,operation.command,'operation',caps,entries);
      if(rule.write)continue;
      const decision=decide(context,rule);
      if(decision.state==='available')return {group:key,operation};
      if(decision.state==='unknown'||decision.state==='failed')unconfirmed??={group:key,operation};
    }
  }
  return context.status==='confirmed' ? fallback : unconfirmed??fallback;
}

export function keepSelection(selection:Selection|undefined,node:string,edited:boolean) {
  return edited || !!selection && (selection.manual || selection.node===node);
}
