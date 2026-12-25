import type { JsonObject } from './contracts.js';

const numberTypes = new Map([
  ['$numberInt','int'], ['$numberLong','long'], ['$numberDouble','double'], ['$numberDecimal','decimal'],
]);
const atomic = new Set(['$date','$oid','$binary','$regularExpression','$timestamp','$minKey','$maxKey',
  '$symbol','$undefined','$dbPointer','$code','$uuid']);

function wrapper(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const keys = Object.keys(value);
  if (keys.length === 1) return keys[0];
}

export function numericType(value: unknown) {
  if (typeof value === 'number')
    return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? 'int' : 'double';
  return numberTypes.get(wrapper(value) ?? '');
}

export function bsonKind(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const key = wrapper(value);
  return numericType(value) ?? (key && atomic.has(key) ? key.slice(1) : typeof value);
}

/** The value comparison alone accepts equal numbers of different BSON types.
 * Only evaluate type paths once the whole document, including its shape, matches.
 */
export function guardedReplacement(collection: string, original: JsonObject, draft: JsonObject): JsonObject {
  const checks: JsonObject[] = [];
  function visit(value: unknown, expression: unknown, depth: number) {
    if (checks.length > 50000 || depth > 40)
      throw new Error('文档结构过于复杂，无法安全核对原文。请保留草稿并缩小修改范围。');
    const kind = bsonKind(value);
    if (kind === 'array') {
      const items = value as unknown[];
      // A long numeric array needs only one expression, even with mixed numeric types.
      if (items.length > 1 && items.every(item => numericType(item))) {
        checks.push({$eq:[{$map:{input:expression,as:'item',in:{$type:'$$item'}}},{$literal:items.map(numericType)}]});
      } else {
        items.forEach((item,index) => visit(item, {$arrayElemAt:[expression,index]},depth+1));
      }
    } else if (kind === 'object') {
      if (Object.hasOwn(value as object,'$code') && Object.hasOwn(value as object,'$scope'))
        throw new Error('无法安全核对带作用域的 BSON 代码，请保留草稿。');
      for (const [key,child] of Object.entries(value as JsonObject)) {
        visit(child, {$getField:{field:{$literal:key},input:expression}},depth+1);
      }
    } else if (numericType(value)) {
      checks.push({$eq:[{$type:expression},kind]});
    }
  }
  visit(original,'$$ROOT',0);
  const same = {$eq:['$$ROOT',{$literal:original}]};
  const command = {update:collection, updates:[{
    q:{_id:original._id, $expr:checks.length ? {$cond:[same,{$and:checks},false]} : same},
    u:{...draft,_id:original._id}, multi:false, upsert:false, collation:{locale:'simple'},
  }]};
  // Reserve space for the execution envelope, target revision and confirmation.
  if (new TextEncoder().encode(JSON.stringify(command)).length > 16*1024*1024 - 8192)
    throw new Error('包含原文的保存请求超过大小限制，无法安全替换。请保留草稿。');
  return command;
}
