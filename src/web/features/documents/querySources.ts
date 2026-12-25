import type { ConnectionEnvironment } from '../../../shared/contracts';
import type { Query } from '../../../shared/document-query';
import { readQuery, checkValues } from '../../../shared/document-query';

export interface QuerySource {
  id:string; name:string; target_address:string; environment:ConnectionEnvironment|null;
  identity_changed:boolean; saved_at:number;
}
export interface Entry {
  id:string; query:Query; updated_at:number; duration?:number; count?:number; name?:string; source:QuerySource|null;
}
export const originOf = (row:Entry) => row.source?.id ?? 'legacy';

export function groupBySource(rows:Entry[]) {
  const groups = new Map<string,Entry[]>();
  for (const row of rows) {
    const id = originOf(row);
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id)!.push(row);
  }
  return [...groups].map(([id,entries])=>{
    const {source, updated_at} = entries[0];
    const label = source ? [source.environment?.name, source.name, source.target_address,
      new Date((source.saved_at || updated_at)*1000).toLocaleString(), '#' + id.slice(0,6)].filter(Boolean).join(' · ') : '来源未记录';
    return { id, label, entries };
  });
}

// Rebuild a read-only query only. Older records are never executable tab state.
export function restoreConditions(entry:Entry) {
  const {database,command,mode,collection} = entry.query;
  const query = readQuery(database,command,mode);
  if (collection !== query.collection) throw new Error('收藏的集合与查询条件不一致，请核对原记录。');
  checkValues(query.command,true);
  return query;
}
