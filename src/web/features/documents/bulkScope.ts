import { isFind, object, sameTarget, type Doc, type Query, type Target } from '../../../shared/document-query';
import { integerValue } from '../../shared/ui/presentation';
import type { Snapshot } from './resultModel';
import type { Connection } from '../../shared/types';

export interface BulkScope extends Target {
  filter:Doc;
  connection:string;
  config?:number;
  revision:string;
}

export function captureScope(query:Query, connection:Pick<Connection,'id'|'runtime_revision'>, revision?:string):BulkScope {
  const {database,collection,command:{filter}}=query;
  if (!revision || query.mode!=='query' || !isFind(query) || query.command.find!==collection || !object(filter))
    throw new Error('请先在条件查询中核对集合和筛选范围。');
  return {database,collection,filter,connection:connection.id,config:connection.runtime_revision,revision};
}

export function checkScope(reviewed:BulkScope, current:BulkScope){
  if (reviewed.connection!==current.connection || reviewed.config!==current.config ||
      reviewed.revision!==current.revision || !sameTarget(reviewed,current) ||
      JSON.stringify(reviewed.filter)!==JSON.stringify(current.filter))
    throw new Error('目标或筛选条件已变化，本次操作未发送。请重新核对范围。');
}

export function bulkCommand(scope:BulkScope, action:{remove:true}|{remove:false;update:unknown}):Doc {
  const {collection,filter:q}=scope;
  return action.remove ? {delete:collection,deletes:[{q,limit:0}]} :
    {update:collection,updates:[{q,u:action.update,multi:true}]};
}

export function bulkPageCount(data:Snapshot|undefined,size:number,target:Target,filter:Doc,stale:boolean) {
  if (!data || stale || data.stale || !isFind(data.query) || !sameTarget(data.query,target) ||
      JSON.stringify(data.query.command.filter??{})!==JSON.stringify(filter)) return;
  const start=data.offset-data.first;
  return data.documents.slice(start,start+size).length;
}

// Display the acknowledged server result only. A count preview cannot fill a missing receipt.
export function bulkResult(value:unknown,remove:boolean) {
  if (!object(value)) return;
  const count=integerValue(value.n);
  if (count===undefined || count<0n) return;
  if (remove) return '实际删除 '+count.toLocaleString()+' 条';
  const modified=integerValue(value.nModified);
  if (modified===undefined || modified<0n || modified>count) return '实际匹配 '+count.toLocaleString()+' 条';
  return '实际匹配 '+count.toLocaleString()+' 条，修改 '+modified.toLocaleString()+' 条';
}
