import { isFind, isWrite, object, type Doc, type Query } from '../../../shared/document-query.js';
import { branch, orderBy, typeOf } from './resultModel.js';

export const shortcuts = {
  eq:'等于当前值', ne:'不等于当前值', gt:'大于当前值', lt:'小于当前值',
  exists:'字段存在', project:'添加到投影', asc:'升序排列', desc:'降序排列',
};
export type Shortcut = keyof typeof shortcuts;
export function fragment(action: Shortcut, path: string[], value: unknown): Doc {
  if (!path.length || path.some(part => !part || part.startsWith('$') || part.includes('.'))) throw new Error('字段名无法直接用作查询路径');
  const field = path.join('.');
  if (action === 'project' || action === 'asc' || action === 'desc') return { [field]:action === 'desc' ? -1 : 1 };
  if (action === 'exists') return { [field]:{$exists:true} };
  if (value === undefined) throw new Error('无法使用缺失值筛选');
  // Literal subdocuments with dollar keys and BSON regexes must never become query operators.
  const plain = action === 'eq' && !(object(value) && Object.keys(value).some(k => k.startsWith('$')) && (branch(value) || '$regularExpression' in value));
  return { [field]:plain ? value : { ['$' + action]:value } };
}
export function applyShortcut(query: Query, action: Shortcut, path: string[], value: unknown): Query {
  if (isWrite(query)) throw new Error('请先打开只读查询');
  const part = fragment(action,path,value);
  const field = path.join('.');
  if (action === 'asc' || action === 'desc') return orderBy(query,field,action === 'asc' ? 1 : -1);
  const command = { ...query.command };
  if (!isFind(query)) {
    command.pipeline = [...command.pipeline as Doc[], action === 'project' ? {$project:part} : {$match:part}];
  } else if (action === 'project') {
    const projection = object(command.projection) ? command.projection : {};
    for (const [name,v] of Object.entries(projection)) {
      if (name === field) {
        if (v !== 1 && v !== true) throw new Error('该字段已有投影设置，请手动调整');
      } else if ((name !== '_id' && (v === 0 || v === false)) || name.startsWith(field + '.') || field.startsWith(name + '.')) {
        throw new Error('与现有投影冲突，请手动调整');
      }
    }
    command.projection = { ...projection,...part };
  } else {
    const filter = object(command.filter) ? command.filter : {};
    command.filter = Object.hasOwn(filter,field) ? {$and:[filter,part]} : { ...filter, ...part };
  }
  return { ...query, command };
}

// Only inspect values already delivered in a bounded result batch.
export function collectFields(rows: Doc[], previous: readonly string[] = [], hints?:Map<string,Set<string>>) {
  const fields = new Set(previous);
  let budget = 4000;
  function visit(value:unknown,path:string,depth:number) {
    if (!branch(value) || depth > 12 || budget <= 0 || fields.size >= 500) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0,3)) visit(item,path,depth+1);
    } else if (object(value)) {
      for (const key of Object.keys(value)) {
        if (--budget < 0 || fields.size >= 500) break;
        if (!key || key.startsWith('$') || key.includes('.')) continue;
        const field = path ? path + '.' + key : key;
        fields.add(field);
        if(hints){
          const types=hints.get(field)??new Set<string>();
          const name=typeOf(value[key]);
          types.add(name==='Long'?'Int64':name);hints.set(field,types);
        }
        visit(value[key],field,depth+1);
      }
    }
  }
  for (const row of rows) visit(row,'',0);
  return Array.from(fields);
}

const operators = '$in $nin $gt $lt $gte $lte $eq $ne $regex $exists $all $size $type $elemMatch $and $or $nor $not $expr'.split(' ');
const stages = '$match $group $project $sort $limit $skip $unwind $lookup $addFields $count $facet $set $unset'.split(' ');
const methods = ['getCollection','getSiblingDB','find','findOne','sort','skip','limit','aggregate'];
export interface Suggestion { label:string; insert:string; detail:string }
export function complete(before:string,after:string,context:string,fields:readonly string[]):Suggestion[] {
  const results:Suggestion[]=[];
  const native = context === 'native';
  const chain = native && /\.\w*$/.test(before) && !/["'][^"']*\.\w*$/.test(before);
  const aggregate = context === 'aggregate' || native && /\baggregate\s*\(/.test(before);
  const stage = aggregate && /(?:\[|}\s*,)\s*\{\s*["']?[\w$]*$/.test(before);
  const quoted = /["'][\w$.\u0080-\uffff]*$/.test(before);
  const quote = quoted ? before.match(/(["'])[\w$.\u0080-\uffff]*$/)?.[1] : undefined;
  const add = (labels:readonly string[],detail:string) => {
    for(const label of labels) {
      const encoded = JSON.stringify(label);
      const insert = quote ? encoded.slice(1,-1).replaceAll("'",quote === "'" ? "\\'" : "'") + (after.startsWith(quote) ? '' : quote) : encoded;
      results.push({label,insert,detail});
    }
  };
  if (!chain) {
    if (stage) add(stages,'聚合阶段');
    else {
      add(fields,'集合字段');
      if (context !== 'projection' && context !== 'sort') add(operators,'查询操作符');
      if (aggregate) {
        add(['$sum','$avg','$first','$last','$push','$min','$max'],'聚合表达式');
        add(fields.map(f => '$'+f),'字段引用');
      }
    }
  }
  if (native && !quoted) for (const name of chain ? methods : ['ObjectId','ISODate', ...methods]) {
    results.push({label:name+'()',insert:name+'()',detail:'MongoDB'});
  }
  return results;
}
