import { bsonKind } from '../../../shared/document-compare';
import type { JsonObject } from '../../shared/types';

export interface ChangeRow {
  path: string;
  values: unknown[];
  changes: string[];
}
function change(before: unknown, after: unknown) {
  if (Object.is(before,after)) return '';
  if (before === undefined) return '新增';
  if (after === undefined) return '删除';
  if (bsonKind(before) !== bsonKind(after)) return '类型变化';
  return JSON.stringify(before) === JSON.stringify(after) ? '' : '修改';
}

export function documentDiff(original: JsonObject, latest: JsonObject, draft: JsonObject, limit=200) {
  const rows: ChangeRow[] = [];
  function visit(path:string, values:unknown[]) {
    if (rows.length > limit || values.every(v=>Object.is(v,values[0]))) return;
    const kind=bsonKind(values[0]);
    if ((kind==='object'||kind==='array') && values.every(v=>bsonKind(v)===kind)) {
      if (kind==='array') {
        const arrays=values as unknown[][];
        const length=Math.max(...arrays.map(a=>a.length));
        for(let i=0;i<length && rows.length<=limit;i++) visit(path+'['+i+']', arrays.map(a=>a[i]));
      } else {
        const objects=values as JsonObject[];
        const keys=new Set(objects.flatMap(obj=>Object.keys(obj)));
        for(const key of keys) {
          const next=/^[a-zA-Z_]\w*$/.test(key) ? path+'.'+key : path+'['+JSON.stringify(key)+']';
          visit(next,objects.map(obj=>Object.hasOwn(obj,key)?obj[key]:undefined));
          if(rows.length>limit) break;
        }
      }
      return;
    }
    const changes=values.map(value=>change(values[0],value));
    if(changes.some(Boolean)) rows.push({path,values,changes});
  }
  visit('$',[original,latest,draft]);
  return {rows:rows.slice(0,limit),truncated:rows.length>limit};
}
