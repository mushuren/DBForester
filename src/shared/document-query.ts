import { parseExpression } from '@babel/parser';
import type { Node } from '@babel/types';
import { writesPipeline } from './command-read.js';

export type Doc = Record<string, unknown>;
export type QueryMode = 'query' | 'native' | 'aggregate';
export interface Target { database: string; collection: string }
export interface Query extends Target { mode: QueryMode; command: Doc }
export interface Conditions { filter: string; projection: string; sort: string; skip: number | null; limit: number | null }
export const blankConditions: Conditions = { filter: '{}', projection: '{}', sort: '{}', skip: null, limit: null };
export const object = (v: unknown): v is Doc => !!v && typeof v === 'object' && !Array.isArray(v);
export const print = (v: unknown) => JSON.stringify(v, null, 2);
export const isFind = (q: Query) => Object.hasOwn(q.command, 'find');
export const sameTarget = (a: Target, b: Target) => a.database === b.database && a.collection === b.collection;

export function integer(value: unknown, field: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(field + ' 需要非负安全整数');
  return value;
}
function name(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('请指定' + label);
  return value;
}
function invalid(node: Node, message: string): never {
  const loc = node.loc?.start;
  throw new Error((loc ? '第 ' + loc.line + ' 行，第 ' + (loc.column + 1) + ' 列 ' : '') + message);
}

function isoDate(iso: string, node: Node) {
  const parts = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d)(?:\.\d{1,3})?)?(?:Z|[+-](\d\d):(\d\d))?)?$/.exec(iso);
  if (!parts) invalid(node,'请输入有效的 ISO 日期');
  const [year,month,day,hour,minute,second,zoneHour,zoneMinute] = parts.slice(1).map(part => Number(part ?? 0));
  const leap = year%4 === 0 && (year%100 !== 0 || year%400 === 0);
  const days = [31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if (month<1 || month>12 || day<1 || day>days[month-1] ||
      hour>23 || minute>59 || second>59 || zoneHour>23 || zoneMinute>59)
    invalid(node,'日期或时间无效');
  const date = new Date(/T/.test(iso) && !/(Z|[+-]\d\d:\d\d)$/.test(iso) ? iso+'Z' : iso);
  if (!Number.isFinite(+date)) invalid(node,'日期无效');
  return { $date:date.toISOString() };
}

// Never evaluate the input. Only literal AST nodes and explicitly allowed BSON constructors produce values.
function literal(node: Node, depth = 0): unknown {
  if (depth > 100) invalid(node, '文档嵌套过深');
  switch (node.type) {
    case 'StringLiteral': case 'BooleanLiteral': return node.value;
    case 'NullLiteral': return null;
    case 'NumericLiteral':
      if (!Number.isFinite(node.value) || Number.isInteger(node.value) && !Number.isSafeInteger(node.value)) {
        invalid(node, '数值超出安全范围，请使用 Extended JSON');
      }
      return node.value;
    case 'UnaryExpression':
      if (node.operator === '-' && node.argument.type === 'NumericLiteral') return -Number(literal(node.argument, depth + 1));
      break;
    case 'RegExpLiteral':
      if (/[^imsu]/.test(node.flags)) invalid(node, '正则表达式仅支持 i、m、s、u 标志');
      return { $regularExpression: { pattern: node.pattern, options: [...node.flags].sort().join('') } };
    case 'ArrayExpression':
      return node.elements.map(e => e ? literal(e, depth + 1) : invalid(node, '数组中不能留空'));
    case 'ObjectExpression': {
      const result: Doc = Object.create(null);
      for (const p of node.properties) {
        if (p.type !== 'ObjectProperty' || p.computed || p.shorthand) invalid(p, '仅支持固定字段名和值');
        const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : invalid(p, '字段名需要是字符串');
        if (Object.hasOwn(result, key)) invalid(p, '字段重复 ' + key);
        result[key] = literal(p.value, depth + 1);
      }
      return { ...result };
    }
    case 'NewExpression': case 'CallExpression': {
      const arg = node.arguments[0];
      if (node.callee.type !== 'Identifier' || node.arguments.length !== 1 || arg.type !== 'StringLiteral') break;
      if (node.callee.name === 'ObjectId') {
        if (!/^[0-9a-f]{24}$/i.test(arg.value)) invalid(arg, 'ObjectId 需要 24 位十六进制字符');
        return { $oid: arg.value.toLowerCase() };
      }
      if (node.callee.name === 'ISODate') return isoDate(arg.value,arg);
    }
  }
  return invalid(node, '仅允许查询字面量、ObjectId、ISODate 和正则表达式');
}

function expression(text: string) {
  try {
    return parseExpression(text.trimEnd().replace(/;$/, ''), { sourceType: 'script' });
  } catch (err) {
    const loc = (err as { loc?: { line: number; column: number } }).loc;
    throw new Error(loc ? '第 ' + loc.line + ' 行，第 ' + (loc.column + 1) + ' 列语法错误' : '查询语法无效');
  }
}
export function parseField(text: string, label: string): Doc {
  try {
    const value = literal(expression(text.trim() ? text : '{}'));
    if (!object(value)) throw new Error('请填写对象');
    return value;
  } catch (error) { throw new Error(label + ' 格式无效，' + (error as Error).message); }
}

const formKeys = ['find', 'filter', 'projection', 'sort', 'skip', 'limit'];
const commonOptions = ['hint', 'collation', 'maxTimeMS', 'allowDiskUse', 'comment', 'let'];
const forbidden = new Set(['$where', '$function', '$accumulator', '$changeStream', '$out', '$merge']);
export function checkValues(value: unknown, privateOnly = false, depth = 0): void {
  if (depth > 110) throw new Error('查询嵌套过深');
  if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
    throw new Error('数值超出安全范围，请使用 Extended JSON');
  }
  if (privateOnly && typeof value === 'string' && /mongodb(?:\+srv)?:\/\/[^/]*@|(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S/i.test(value)) throw new Error('含凭据的查询不会保存');
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.has(key)) throw new Error('原生查询不支持 ' + key);
    if (privateOnly && /(password|passwd|pwd|connectionstring|secret|token|api[_-]?key|(?:^|\.)uri)(?:$|\.)/i.test(key)) {
      throw new Error('含凭据的查询不会保存');
    }
    checkValues(item, privateOnly, depth + 1);
  }
}

export function readQuery(database: string, command: Doc, mode: QueryMode = 'native'): Query {
  name(database, '数据库');
  const op = Object.keys(command)[0];
  if (op !== 'find' && op !== 'aggregate') throw new Error('仅支持 find、findOne 和只读 aggregate 查询');
  const collection = name(command[op], '集合');
  const allowed = op === 'find' ? formKeys : ['aggregate', 'pipeline', 'cursor'];
  for (const key of Object.keys(command)) {
    if (![...allowed, ...commonOptions].includes(key)) throw new Error('不支持查询参数 ' + key);
  }
  checkValues(command);
  if (op === 'aggregate') {
    if (!Array.isArray(command.pipeline) || !command.pipeline.every(object)) throw new Error('聚合管道需要是阶段数组');
    if ('cursor' in command && (!object(command.cursor) || Object.keys(command.cursor).some(k => k !== 'batchSize'))) throw new Error('游标选项无效');
    if (object(command.cursor) && 'batchSize' in command.cursor) integer(command.cursor.batchSize, 'batchSize');
    command = { ...command, cursor: command.cursor ?? {} };
  } else {
    for (const field of ['filter', 'projection', 'sort']) if (field in command && !object(command[field])) throw new Error(field + ' 需要是对象');
    for (const field of ['limit', 'skip']) if (field in command) integer(command[field], field);
  }
  return { database, collection, command, mode };
}
export function fromConditions(target: Target, form: Omit<Conditions,'filter'> & {filter:string|Doc}): Query {
  const filter=typeof form.filter==='string' ? parseField(form.filter,'筛选条件') : form.filter;
  const command: Doc = { find: target.collection, filter };
  for (const [key, label] of [['projection', '投影'], ['sort', '排序']] as const) {
    const field = parseField(form[key], label);
    if (Object.keys(field).length) command[key] = field;
  }
  if (form.skip != null && form.skip !== 0) command.skip = integer(form.skip, '跳过条数');
  if (form.limit != null && form.limit !== 0) command.limit = integer(form.limit, '返回上限');
  return readQuery(target.database, command, 'query');
}
export function fromPipeline(target: Target, text: string): Query {
  const pipeline = literal(expression(text));
  if (!Array.isArray(pipeline) || !pipeline.every(object)) throw new Error('聚合管道需要是阶段数组');
  name(target.collection, '集合');
  return { database: target.database, collection: target.collection, mode: 'aggregate', command: { aggregate: target.collection, pipeline, cursor: {} } };
}
export function isWrite(q: Query) { return !isFind(q) && writesPipeline(q.command.pipeline); }

export function parseNative(text: string, currentDatabase: string): Query {
  const expr = expression(text);
  if (expr.type === 'ObjectExpression') return readQuery(currentDatabase, literal(expr) as Doc);
  const chain: { method: string; args: unknown[] }[] = [];
  let node: Node = expr;
  while (node.type === 'CallExpression') {
    const callee: Node = node.callee;
    if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier' || chain.length > 7) invalid(node, '不支持这种调用');
    chain.unshift({ method: callee.property.name, args: node.arguments.map(arg => literal(arg)) });
    node = callee.object;
  }
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    chain.unshift({ method: 'getCollection', args: [node.property.name] });
    node = node.object;
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed &&
        node.callee.property.type === 'Identifier' && node.callee.property.name === 'getSiblingDB') {
      chain.unshift({ method: 'getSiblingDB', args: node.arguments.map(a => literal(a)) });
      node = node.callee.object;
    }
  }
  if (node.type !== 'Identifier' || node.name !== 'db') invalid(node, '请从 db 开始编写单条查询');
  function take(method: string) {
    const part = chain.shift();
    if (part?.method !== method || part.args.length !== 1) throw new Error('请正确指定 ' + method + ' 的参数');
    return name(part.args[0], method);
  }
  const database = chain[0]?.method === 'getSiblingDB' ? take('getSiblingDB') : currentDatabase;
  const collection = take('getCollection');
  const op = chain.shift();
  if (!op || !['find', 'findOne', 'aggregate'].includes(op.method)) throw new Error('只支持 find、findOne、aggregate');
  if (op.method === 'aggregate') {
    if (chain.length || op.args.length !== 1) throw new Error('aggregate 需要一个阶段数组');
    return readQuery(database, { aggregate: collection, pipeline: op.args[0] });
  }
  if (op.args.length > 2 || op.method === 'findOne' && chain.length) throw new Error('请检查查询参数或链式调用');
  const command: Doc = { find: collection, filter: op.args.length ? op.args[0] : {} };
  if (op.args.length === 2) command.projection = op.args[1];
  if (op.method === 'findOne') command.limit = 1;
  for (const { method, args } of chain) {
    if (!['sort', 'skip', 'limit'].includes(method) || method in command || args.length !== 1) throw new Error('无效或重复的查询选项 ' + method);
    command[method] = args[0];
  }
  return readQuery(database, command);
}

export function toConditions(q: Query): Conditions {
  const c = q.command;
  if (!isFind(q)) throw new Error('聚合查询请使用聚合管道');
  const extra = Object.keys(c).filter(k => !formKeys.includes(k));
  if (extra.length) throw new Error('条件查询不支持 ' + extra.join('、') + '，已保留原生语句');
  return { filter: print(c.filter ?? {}), projection: print(c.projection ?? {}), sort: print(c.sort ?? {}),
    limit: (c.limit as number) || null, skip: (c.skip as number) || null };
}
export function toPipeline(q: Query) {
  if (isFind(q)) throw new Error('文档查询请使用条件查询');
  const extra = Object.keys(q.command).filter(k => !['aggregate','pipeline','cursor'].includes(k));
  if (Object.keys(q.command.cursor as Doc).length) extra.push('cursor');
  if (extra.length) throw new Error('阶段数组不支持 ' + extra.join('、') + '，已保留原生语句');
  return print(q.command.pipeline);
}
export function nativeText(q: Query, currentDb = q.database) {
  const c = q.command;
  const root = currentDb === q.database ? 'db' : 'db.getSiblingDB(' + JSON.stringify(q.database) + ')';
  const base = root + '.getCollection(' + JSON.stringify(q.collection) + ')';
  if (isWrite(q)) throw new Error('写入聚合请在聚合管道中执行');
  if (!isFind(q)) {
    try { return base + '.aggregate(' + toPipeline(q) + ')'; } catch { return print(c); }
  }
  if (Object.keys(c).some(k => !formKeys.includes(k))) return print(c);
  return base + '.find(' + print(c.filter ?? {}) + (c.projection ? ', ' + print(c.projection) : '') + ')' +
    ['sort','skip','limit'].filter(k => k in c).map(k => '\n  .' + k + '(' + print(c[k]) + ')').join('');
}
